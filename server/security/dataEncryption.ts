import crypto from 'crypto';
import type { Schema } from 'mongoose';

const ENC_PREFIX = 'enc:v1:';
const MIXED_ENC_FLAG = 'v1';

export interface EncryptedModelConfig {
  stringFields?: string[];
  stringArrayFields?: string[];
  mixedFields?: string[];
  blindIndexes?: Array<{
    sourceField: string;
    hashField: string;
  }>;
}

let cachedRawKeyString: string | undefined;
let cachedKeyBuffer: Buffer | null = null;

function resolveEncryptionKeyBuffer(): Buffer | null {
  const raw = (process.env.DATA_ENCRYPTION_KEY || '').trim();
  if (!raw) {
    cachedRawKeyString = '';
    cachedKeyBuffer = null;
    return null;
  }

  if (cachedRawKeyString === raw && cachedKeyBuffer) {
    return cachedKeyBuffer;
  }

  cachedRawKeyString = raw;

  // 64 hex chars = 32 bytes (256-bit AES key)
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    cachedKeyBuffer = Buffer.from(raw, 'hex');
    return cachedKeyBuffer;
  }

  // Base64 32 bytes
  try {
    const b64 = Buffer.from(raw, 'base64');
    if (b64.length === 32 && b64.toString('base64').replace(/=+$/, '') === raw.replace(/=+$/, '')) {
      cachedKeyBuffer = b64;
      return cachedKeyBuffer;
    }
  } catch {
    // fallback to SHA-256 derivation
  }

  // Derive deterministic 32-byte key from arbitrary passphrase
  cachedKeyBuffer = crypto.createHash('sha256').update(raw, 'utf8').digest();
  return cachedKeyBuffer;
}

export function isDataEncryptionEnabled(): boolean {
  return resolveEncryptionKeyBuffer() !== null;
}

export function isEncryptedString(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(ENC_PREFIX);
}

export function isEncryptedMixedWrapper(value: unknown): value is { __enc: string; payload: string } {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (value as any).__enc === MIXED_ENC_FLAG &&
    typeof (value as any).payload === 'string'
  );
}

export function encryptText(plain: unknown): string {
  if (plain === null || plain === undefined) return '';
  const str = typeof plain === 'string' ? plain : String(plain);
  if (str === '') return '';
  if (isEncryptedString(str)) return str;

  const key = resolveEncryptionKeyBuffer();
  if (!key) return str;

  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(str, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${ENC_PREFIX}${iv.toString('base64url')}:${authTag.toString('base64url')}:${encrypted.toString('base64url')}`;
}

export function decryptText(cipherText: unknown): string {
  if (cipherText === null || cipherText === undefined) return '';
  if (typeof cipherText !== 'string') return String(cipherText);
  if (!isEncryptedString(cipherText)) return cipherText;

  const key = resolveEncryptionKeyBuffer();
  if (!key) return cipherText;

  try {
    const body = cipherText.slice(ENC_PREFIX.length);
    const parts = body.split(':');
    if (parts.length !== 3) return cipherText;

    const [ivB64, tagB64, dataB64] = parts;
    const iv = Buffer.from(ivB64, 'base64url');
    const authTag = Buffer.from(tagB64, 'base64url');
    const encryptedData = Buffer.from(dataB64, 'base64url');

    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(encryptedData), decipher.final()]);
    return decrypted.toString('utf8');
  } catch (err) {
    console.warn('[DataEncryption] No se pudo descifrar un campo (verifique DATA_ENCRYPTION_KEY):', (err as any)?.message || err);
    return cipherText;
  }
}

/**
 * Unwraps single or accidentally multi-layered enc:v1: ciphertexts up to maxDepth.
 */
export function decryptDeepText(cipherText: unknown, maxDepth = 4): string {
  if (cipherText === null || cipherText === undefined) return '';
  let current = typeof cipherText === 'string' ? cipherText : String(cipherText);
  for (let i = 0; i < maxDepth; i++) {
    if (!isEncryptedString(current)) break;
    const next = decryptText(current);
    if (next === current) break;
    current = next;
  }
  return current;
}

export function encryptMixedValue(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (isEncryptedMixedWrapper(value) || isEncryptedString(value)) return value;

  const key = resolveEncryptionKeyBuffer();
  if (!key) return value;

  try {
    const serialized = JSON.stringify(value);
    return {
      __enc: MIXED_ENC_FLAG,
      payload: encryptText(serialized),
    };
  } catch {
    return value;
  }
}

export function decryptMixedValue(value: unknown): unknown {
  if (value === null || value === undefined) return value;

  if (isEncryptedMixedWrapper(value)) {
    if (!isDataEncryptionEnabled()) return value;
    const jsonStr = decryptText(value.payload);
    if (jsonStr === value.payload && isEncryptedString(jsonStr)) {
      return value;
    }
    try {
      return JSON.parse(jsonStr);
    } catch {
      return value;
    }
  }

  if (isEncryptedString(value)) {
    const decrypted = decryptText(value);
    if (decrypted === value) return value;
    try {
      return JSON.parse(decrypted);
    } catch {
      return decrypted;
    }
  }

  return value;
}

export function computeBlindIndex(value: unknown): string {
  if (value === null || value === undefined) return '';
  const normalized = String(value).trim().toLowerCase();
  if (!normalized) return '';

  const key = resolveEncryptionKeyBuffer();
  if (!key) return '';

  return crypto.createHmac('sha256', key).update(normalized, 'utf8').digest('hex');
}

function getNestedValue(obj: Record<string, any>, dotPath: string): unknown {
  const segments = dotPath.split('.');
  let curr: any = obj;
  for (const seg of segments) {
    if (curr === null || curr === undefined || typeof curr !== 'object') return undefined;
    curr = curr[seg];
  }
  return curr;
}

function setNestedValue(obj: Record<string, any>, dotPath: string, value: unknown): void {
  const segments = dotPath.split('.');
  let curr: any = obj;
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i];
    if (!curr[seg] || typeof curr[seg] !== 'object') {
      curr[seg] = {};
    }
    curr = curr[seg];
  }
  curr[segments[segments.length - 1]] = value;
}

function hasNestedOwn(obj: Record<string, any>, dotPath: string): boolean {
  const segments = dotPath.split('.');
  let curr: any = obj;
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i];
    if (curr === null || curr === undefined || typeof curr !== 'object' || !(seg in curr)) {
      return false;
    }
    curr = curr[seg];
  }
  return curr !== null && curr !== undefined && typeof curr === 'object' && segments[segments.length - 1] in curr;
}

/**
 * Encrypts sensitive fields on a plain document or Mongoose document's target object.
 */
export function encryptPlainObject(
  input: Record<string, any>,
  config: EncryptedModelConfig
): Record<string, any> {
  if (!input || typeof input !== 'object') return input;

  // Compute blind indexes FIRST from plaintext values (unwrapping if already encrypted)
  if (isDataEncryptionEnabled() && config.blindIndexes) {
    for (const { sourceField, hashField } of config.blindIndexes) {
      if (hasNestedOwn(input, sourceField)) {
        const rawVal = getNestedValue(input, sourceField);
        if (typeof rawVal === 'string') {
          const plainVal = isEncryptedString(rawVal) ? decryptDeepText(rawVal) : rawVal;
          if (!isEncryptedString(plainVal)) {
            input[hashField] = computeBlindIndex(plainVal);
          }
        }
      }
    }
  }

  if (!isDataEncryptionEnabled()) {
    return input;
  }

  if (config.stringFields) {
    for (const field of config.stringFields) {
      if (hasNestedOwn(input, field)) {
        const val = getNestedValue(input, field);
        if (typeof val === 'string' && val !== '' && !isEncryptedString(val)) {
          setNestedValue(input, field, encryptText(val));
        }
      }
    }
  }

  if (config.stringArrayFields) {
    for (const field of config.stringArrayFields) {
      if (hasNestedOwn(input, field)) {
        const val = getNestedValue(input, field);
        if (Array.isArray(val)) {
          const encArr = val.map((item) =>
            typeof item === 'string' && item !== '' && !isEncryptedString(item)
              ? encryptText(item)
              : item
          );
          setNestedValue(input, field, encArr);
        }
      }
    }
  }

  if (config.mixedFields) {
    for (const field of config.mixedFields) {
      if (hasNestedOwn(input, field)) {
        const val = getNestedValue(input, field);
        if (val !== null && val !== undefined && !isEncryptedMixedWrapper(val) && !isEncryptedString(val)) {
          setNestedValue(input, field, encryptMixedValue(val));
        }
      }
    }
  }

  return input;
}

/**
 * Decrypts sensitive fields on a plain or lean document in place.
 */
export function decryptPlainObject<T extends Record<string, any>>(
  input: T,
  config: EncryptedModelConfig
): T {
  if (!input || typeof input !== 'object') return input;

  if (config.stringFields) {
    for (const field of config.stringFields) {
      if (hasNestedOwn(input, field)) {
        const val = getNestedValue(input, field);
        if (isEncryptedString(val)) {
          setNestedValue(input, field, decryptDeepText(val));
        }
      }
    }
  }

  if (config.stringArrayFields) {
    for (const field of config.stringArrayFields) {
      if (hasNestedOwn(input, field)) {
        const val = getNestedValue(input, field);
        if (Array.isArray(val)) {
          const decArr = val.map((item) => (isEncryptedString(item) ? decryptDeepText(item) : item));
          setNestedValue(input, field, decArr);
        }
      }
    }
  }

  if (config.mixedFields) {
    for (const field of config.mixedFields) {
      if (hasNestedOwn(input, field)) {
        const val = getNestedValue(input, field);
        if (isEncryptedMixedWrapper(val) || isEncryptedString(val)) {
          setNestedValue(input, field, decryptMixedValue(val));
        }
      }
    }
  }

  // Strip internal blind-index hash fields from returned documents
  if (config.blindIndexes) {
    for (const { hashField } of config.blindIndexes) {
      if (hashField in input) {
        delete input[hashField];
      }
    }
  }

  return input;
}

function decryptMongooseDocOrLean(doc: any, config: EncryptedModelConfig) {
  if (!doc) return;
  if (Array.isArray(doc)) {
    for (const item of doc) {
      decryptMongooseDocOrLean(item, config);
    }
    return;
  }
  if (typeof doc !== 'object') return;

  // Mongoose Document instance stores raw fields on _doc
  if (doc._doc && typeof doc._doc === 'object') {
    decryptPlainObject(doc._doc, config);
  } else {
    decryptPlainObject(doc, config);
  }
}

function cloneAndEncryptUpdatePayload(
  rawUpdate: Record<string, any>,
  config: EncryptedModelConfig
): Record<string, any> {
  if (!rawUpdate || typeof rawUpdate !== 'object') return rawUpdate;

  const update = { ...rawUpdate };

  if (update.$set && typeof update.$set === 'object') {
    const clonedSet = JSON.parse(JSON.stringify(update.$set));
    update.$set = encryptPlainObject(clonedSet, config);
  }

  if (update.$setOnInsert && typeof update.$setOnInsert === 'object') {
    const clonedInsert = JSON.parse(JSON.stringify(update.$setOnInsert));
    update.$setOnInsert = encryptPlainObject(clonedInsert, config);
  }

  // Handle direct top-level fields if any (non-$ operators)
  const topLevelKeys = Object.keys(update).filter((k) => !k.startsWith('$'));
  if (topLevelKeys.length > 0) {
    const topObj: Record<string, any> = {};
    for (const k of topLevelKeys) {
      topObj[k] = update[k];
    }
    const encryptedTop = encryptPlainObject(JSON.parse(JSON.stringify(topObj)), config);
    for (const k of Object.keys(encryptedTop)) {
      update[k] = encryptedTop[k];
    }
  }

  return update;
}

/**
 * Mongoose plugin that transparently encrypts on write and decrypts on read.
 */
export function applyFieldEncryptionPlugin(schema: Schema, config: EncryptedModelConfig): void {
  // Automatically add blind index schema fields if declared
  if (config.blindIndexes && config.blindIndexes.length > 0) {
    const hashFieldsDef: Record<string, any> = {};
    for (const { hashField } of config.blindIndexes) {
      if (!schema.path(hashField)) {
        hashFieldsDef[hashField] = { type: String, default: '', index: true };
      }
    }
    if (Object.keys(hashFieldsDef).length > 0) {
      schema.add(hashFieldsDef);
    }
  }

  schema.pre('save', function () {
    const doc: any = this;
    if (doc._doc && typeof doc._doc === 'object') {
      encryptPlainObject(doc._doc, config);
    } else {
      encryptPlainObject(doc, config);
    }
  });

  schema.post('save', function (doc: any) {
    decryptMongooseDocOrLean(doc, config);
  });

  schema.pre('insertMany', function (docs: any[]) {
    if (!Array.isArray(docs)) return;
    for (let i = 0; i < docs.length; i++) {
      if (docs[i] && typeof docs[i] === 'object') {
        docs[i] = encryptPlainObject(JSON.parse(JSON.stringify(docs[i])), config);
      }
    }
  });

  schema.post('insertMany', function (docs: any) {
    decryptMongooseDocOrLean(docs, config);
  });

  const handlePreUpdate = function (this: any) {
    const rawUpdate = this.getUpdate();
    if (!rawUpdate || typeof rawUpdate !== 'object') return;
    const encryptedUpdate = cloneAndEncryptUpdatePayload(rawUpdate, config);
    this.setUpdate(encryptedUpdate);
  };

  schema.pre('findOneAndUpdate', handlePreUpdate);
  schema.pre('updateOne', handlePreUpdate);
  schema.pre('updateMany', handlePreUpdate);

  schema.post('find', function (docs: any) {
    decryptMongooseDocOrLean(docs, config);
  });
  schema.post('findOne', function (doc: any) {
    decryptMongooseDocOrLean(doc, config);
  });
  schema.post('findOneAndUpdate', function (doc: any) {
    decryptMongooseDocOrLean(doc, config);
  });
}

/**
 * Encrypts Mongoose bulkWrite operations in place (since bulkWrite bypasses Mongoose hooks).
 */
export function encryptBulkWriteOps(
  ops: any[],
  config: EncryptedModelConfig
): any[] {
  if (!Array.isArray(ops)) return ops;
  return ops.map((op) => {
    if (op.updateOne && op.updateOne.update) {
      return {
        ...op,
        updateOne: {
          ...op.updateOne,
          update: cloneAndEncryptUpdatePayload(op.updateOne.update, config),
        },
      };
    }
    if (op.updateMany && op.updateMany.update) {
      return {
        ...op,
        updateMany: {
          ...op.updateMany,
          update: cloneAndEncryptUpdatePayload(op.updateMany.update, config),
        },
      };
    }
    if (op.insertOne && op.insertOne.document) {
      return {
        ...op,
        insertOne: {
          document: encryptPlainObject(JSON.parse(JSON.stringify(op.insertOne.document)), config),
        },
      };
    }
    return op;
  });
}

/**
 * Checks if any configured field on a raw MongoDB document still needs encryption or blind index backfill.
 */
export function documentNeedsEncryption(
  rawDoc: Record<string, any>,
  config: EncryptedModelConfig
): boolean {
  if (!rawDoc || !isDataEncryptionEnabled()) return false;

  if (config.stringFields) {
    for (const f of config.stringFields) {
      const val = getNestedValue(rawDoc, f);
      if (typeof val === 'string' && val !== '' && !isEncryptedString(val)) {
        return true;
      }
    }
  }

  if (config.stringArrayFields) {
    for (const f of config.stringArrayFields) {
      const val = getNestedValue(rawDoc, f);
      if (Array.isArray(val) && val.some((x) => typeof x === 'string' && x !== '' && !isEncryptedString(x))) {
        return true;
      }
    }
  }

  if (config.mixedFields) {
    for (const f of config.mixedFields) {
      const val = getNestedValue(rawDoc, f);
      if (val !== null && val !== undefined && !isEncryptedMixedWrapper(val) && !isEncryptedString(val)) {
        return true;
      }
    }
  }

  if (config.blindIndexes) {
    for (const { sourceField, hashField } of config.blindIndexes) {
      const val = getNestedValue(rawDoc, sourceField);
      if (typeof val === 'string' && val !== '') {
        if (!rawDoc[hashField]) {
          return true;
        }
        const plainVal = isEncryptedString(val) ? decryptDeepText(val) : val;
        if (!isEncryptedString(plainVal)) {
          const expectedHash = computeBlindIndex(plainVal);
          if (expectedHash && rawDoc[hashField] !== expectedHash) {
            return true;
          }
        }
      }
    }
  }

  return false;
}
