import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { isDBConnected, withDBTimeout } from '../db/connection.js';
import { SystemConfigModel } from '../models/schemas.js';
import {
  isDataEncryptionEnabled,
  isEncryptedString,
  encryptText,
  decryptDeepText,
} from './dataEncryption.js';

export interface AuthTokenPayload {
  sub: string;
  login: string;
  rol: string;
  colegioId: string | null;
  sessionId: string;
  iat: number;
  exp: number;
}

export interface AuthenticatedRequest extends Request {
  auth?: AuthTokenPayload;
  tamperedAuthToken?: boolean;
}

// Signing secret read from process.env, persisted in MongoDB across restarts/lambdas, or ephemeral per-boot fallback when running without DB
const EPHEMERAL_FALLBACK_SECRET = crypto.randomBytes(32).toString('hex');
let dbPersistedSessionSecret: string | null = null;
let sessionSecretInitPromise: Promise<string | null> | null = null;
const SESSION_SECRET_CONFIG_ID = 'auth-session-secret';

function getSessionSecret(): string {
  const configured = (process.env.SESSION_SECRET || '').trim();
  if (configured.length >= 16) return configured;
  if (dbPersistedSessionSecret && dbPersistedSessionSecret.length >= 16) {
    return dbPersistedSessionSecret;
  }
  return EPHEMERAL_FALLBACK_SECRET;
}

export function getSessionSecretMode(): 'env' | 'mongodb' | 'ephemeral' {
  const configured = (process.env.SESSION_SECRET || '').trim();
  if (configured.length >= 16) return 'env';
  if (dbPersistedSessionSecret && dbPersistedSessionSecret.length >= 16) return 'mongodb';
  return 'ephemeral';
}

export async function ensurePersistentSessionSecret(): Promise<void> {
  const configured = (process.env.SESSION_SECRET || '').trim();
  if (configured.length >= 16) return;
  if (dbPersistedSessionSecret && dbPersistedSessionSecret.length >= 16) return;
  if (!isDBConnected()) return;

  if (!sessionSecretInitPromise) {
    sessionSecretInitPromise = (async () => {
      try {
        const existing: any = await withDBTimeout(
          SystemConfigModel.findOne({ id: SESSION_SECRET_CONFIG_ID }).lean(),
          3000,
          'loadSessionSecret'
        );
        if (existing?.value) {
          const decrypted = decryptDeepText(existing.value).trim();
          if (!isEncryptedString(decrypted) && decrypted.length >= 32) {
            dbPersistedSessionSecret = decrypted;
            return dbPersistedSessionSecret;
          }
          console.warn(
            '[SessionAuth] No se pudo descifrar auth-session-secret almacenado; verifique que DATA_ENCRYPTION_KEY coincida en todos los entornos.'
          );
          return null;
        }

        const generated = crypto.randomBytes(32).toString('hex');
        const valueToStore = isDataEncryptionEnabled() ? encryptText(generated) : generated;
        const created: any = await withDBTimeout(
          SystemConfigModel.findOneAndUpdate(
            { id: SESSION_SECRET_CONFIG_ID },
            {
              $setOnInsert: {
                id: SESSION_SECRET_CONFIG_ID,
                value: valueToStore,
                actualizadoEn: new Date().toISOString(),
              },
            },
            { upsert: true, new: true }
          ).lean(),
          3000,
          'saveSessionSecret'
        );
        if (created?.value) {
          const decrypted = decryptDeepText(created.value).trim();
          if (!isEncryptedString(decrypted) && decrypted.length >= 32) {
            dbPersistedSessionSecret = decrypted;
            return dbPersistedSessionSecret;
          }
        }
        return null;
      } catch (err: any) {
        console.warn('[SessionAuth] Aviso al sincronizar clave de sesión en MongoDB:', err?.message || err);
        return null;
      } finally {
        sessionSecretInitPromise = null;
      }
    })();
  }

  await sessionSecretInitPromise;
}

const DEFAULT_TOKEN_TTL_SECONDS = 12 * 60 * 60; // 12 hours

function toBase64Url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function fromBase64Url(input: string): Buffer {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64');
}

export function signAuthToken(payload: {
  sub: string;
  login: string;
  rol: string;
  colegioId?: string | null;
  sessionId?: string;
  ttlSeconds?: number;
}): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const fullPayload: AuthTokenPayload = {
    sub: String(payload.sub),
    login: String(payload.login || ''),
    rol: String(payload.rol || '').toLowerCase().trim(),
    colegioId: payload.colegioId ? String(payload.colegioId) : null,
    sessionId: String(payload.sessionId || ''),
    iat: nowSec,
    exp: nowSec + (payload.ttlSeconds || DEFAULT_TOKEN_TTL_SECONDS),
  };

  const headerB64 = toBase64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payloadB64 = toBase64Url(JSON.stringify(fullPayload));
  const data = `${headerB64}.${payloadB64}`;
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(data)
    .digest();
  const sigB64 = toBase64Url(sig);
  return `${data}.${sigB64}`;
}

export function verifyAuthTokenDetailed(
  token: string
): { valid: true; payload: AuthTokenPayload } | { valid: false; reason: 'expired' | 'invalid' } {
  if (!token || typeof token !== 'string') return { valid: false, reason: 'invalid' };
  const parts = token.trim().split('.');
  if (parts.length !== 3) return { valid: false, reason: 'invalid' };

  const [headerB64, payloadB64, sigB64] = parts;
  if (!headerB64 || !payloadB64 || !sigB64) return { valid: false, reason: 'invalid' };

  try {
    const data = `${headerB64}.${payloadB64}`;
    const expectedSig = crypto
      .createHmac('sha256', getSessionSecret())
      .update(data)
      .digest();
    const providedSig = fromBase64Url(sigB64);

    if (expectedSig.length !== providedSig.length) return { valid: false, reason: 'invalid' };
    if (!crypto.timingSafeEqual(expectedSig, providedSig)) return { valid: false, reason: 'invalid' };

    const decoded = JSON.parse(fromBase64Url(payloadB64).toString('utf8')) as AuthTokenPayload;
    if (!decoded || typeof decoded.sub !== 'string' || typeof decoded.exp !== 'number') {
      return { valid: false, reason: 'invalid' };
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (decoded.exp <= nowSec) {
      return { valid: false, reason: 'expired' };
    }

    return { valid: true, payload: decoded };
  } catch {
    return { valid: false, reason: 'invalid' };
  }
}

export function verifyAuthToken(token: string): AuthTokenPayload | null {
  const res = verifyAuthTokenDetailed(token);
  return res.valid ? res.payload : null;
}

export function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || typeof authHeader !== 'string') return null;
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  return token || null;
}

// Track explicitly revoked sessionIds (terminated by Superusuario Sentinel) until their natural expiry
const revokedSessionsMap = new Map<string, number>();

export function revokeSessionId(sessionId?: string | null, ttlMs = 12 * 60 * 60 * 1000): void {
  const clean = String(sessionId || '').trim();
  if (!clean) return;
  revokedSessionsMap.set(clean, Date.now() + ttlMs);
}

export function isSessionRevoked(sessionId?: string | null): boolean {
  const clean = String(sessionId || '').trim();
  if (!clean) return false;
  const expiresAt = revokedSessionsMap.get(clean);
  if (!expiresAt) return false;
  if (Date.now() > expiresAt) {
    revokedSessionsMap.delete(clean);
    return false;
  }
  return true;
}

export async function attachAuthContext(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const token = extractBearerToken(req);
    if (token) {
      if (getSessionSecretMode() === 'ephemeral' && isDBConnected()) {
        await ensurePersistentSessionSecret();
      }
      const verified = verifyAuthTokenDetailed(token);
      if (verified.valid) {
        if (!isSessionRevoked(verified.payload.sessionId)) {
          req.auth = verified.payload;
        }
      } else if (verified.reason === 'invalid') {
        req.tamperedAuthToken = true;
      }
    }
  } finally {
    next();
  }
}

export function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  if (!req.auth) {
    res.status(401).json({
      success: false,
      code: 'UNAUTHORIZED',
      error: 'Autenticación requerida. Inicia sesión para acceder a este recurso.',
    });
    return;
  }
  next();
}

export function requireRoles(...allowedRoles: string[]) {
  const normalizedAllowed = new Set(allowedRoles.map((r) => r.toLowerCase().trim()));
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.auth) {
      res.status(401).json({
        success: false,
        code: 'UNAUTHORIZED',
        error: 'Autenticación requerida.',
      });
      return;
    }
    const userRole = String(req.auth.rol || '').toLowerCase().trim();
    if (!normalizedAllowed.has(userRole)) {
      res.status(403).json({
        success: false,
        code: 'FORBIDDEN',
        error: 'No cuentas con los permisos necesarios para realizar esta operación.',
      });
      return;
    }
    next();
  };
}

export const GLOBAL_ROLES = new Set(['superusuario', 'soporte']);
export const COLLEGE_ADMIN_ROLES = new Set([
  'superusuario',
  'soporte',
  'administrador',
  'control_escolar',
  'directivo',
  'coordinador',
]);
export const STAFF_ROLES = new Set([
  'superusuario',
  'soporte',
  'administrador',
  'control_escolar',
  'directivo',
  'coordinador',
  'supervisor',
  'prefecto',
  'docente',
  'psicologo',
]);

export function isGlobalRole(role?: string | null): boolean {
  return GLOBAL_ROLES.has(String(role || '').toLowerCase().trim());
}

export function canAccessCollege(
  auth: AuthTokenPayload | undefined,
  targetCollegeId?: string | null
): boolean {
  if (!auth) return false;
  if (isGlobalRole(auth.rol)) return true;
  if (!targetCollegeId) return false;
  return auth.colegioId === targetCollegeId;
}

/**
 * Safely coerces an untrusted query/param input to a plain string,
 * rejecting objects/arrays to block NoSQL operator injection (e.g. {"$ne": ""}).
 */
export function safeString(val: unknown): string {
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number' || typeof val === 'boolean') return String(val).trim();
  return '';
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Deeply removes MongoDB "$" operator keys and prototype-pollution keys
 * from untrusted request payloads before passing into DB filters or $set updates.
 */
export function sanitizePayload<T>(input: T, depth = 0): T {
  if (depth > 12 || input === null || input === undefined) return input;
  if (Array.isArray(input)) {
    return input.map((item) => sanitizePayload(item, depth + 1)) as unknown as T;
  }
  if (typeof input === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(input as Record<string, any>)) {
      if (FORBIDDEN_KEYS.has(k) || k.startsWith('$')) {
        continue;
      }
      // Prevent dot-path prototype tricks if needed, keep legitimate nested fields sanitized
      if (k.includes('__proto__') || k.includes('constructor.') || k.includes('prototype.')) {
        continue;
      }
      out[k] = sanitizePayload(v, depth + 1);
    }
    return out as T;
  }
  return input;
}

export function sanitizeBodyMiddleware(
  req: Request,
  _res: Response,
  next: NextFunction
): void {
  if (req.body && typeof req.body === 'object') {
    req.body = sanitizePayload(req.body);
  }
  next();
}

/**
 * Redacts sensitive password fields on user/student records according to caller privilege.
 * - Non-admin roles (alumno, tutor, docente, psicologo, etc.) never receive other users' passwords.
 * - Non-superusers never receive superusuario or soporte passwords.
 */
export function sanitizeUserForViewer(userDoc: any, auth?: AuthTokenPayload): any {
  if (!userDoc || typeof userDoc !== 'object') return userDoc;
  const clone = { ...userDoc };
  delete clone._id;
  delete clone.__v;

  const viewerRole = String(auth?.rol || '').toLowerCase().trim();
  const targetRole = String(clone.rol || '').toLowerCase().trim();
  const isSameUser = Boolean(auth?.sub && clone.id === auth.sub);

  if (!auth) {
    delete clone.password;
    return clone;
  }

  // Never expose superusuario/soporte passwords to anyone other than themselves or superusuario
  if ((targetRole === 'superusuario' || targetRole === 'soporte') && viewerRole !== 'superusuario' && !isSameUser) {
    delete clone.password;
    return clone;
  }

  // Only global admins or same-college administrative roles can view managed user credentials
  const isViewerCollegeAdmin =
    COLLEGE_ADMIN_ROLES.has(viewerRole) &&
    (isGlobalRole(viewerRole) || (auth.colegioId && clone.colegioId === auth.colegioId));

  if (!isViewerCollegeAdmin && !isSameUser) {
    delete clone.password;
  } else if (isSameUser && !COLLEGE_ADMIN_ROLES.has(viewerRole)) {
    // Non-admin user does not need plaintext password returned in bootstrap list
    delete clone.password;
  }

  return clone;
}

export function sanitizeStudentForViewer(studentDoc: any, auth?: AuthTokenPayload): any {
  if (!studentDoc || typeof studentDoc !== 'object') return studentDoc;
  const clone = { ...studentDoc };
  delete clone._id;
  delete clone.__v;

  if (!auth) {
    delete clone.password;
    return clone;
  }

  const viewerRole = String(auth.rol || '').toLowerCase().trim();
  const isViewerCollegeAdmin =
    COLLEGE_ADMIN_ROLES.has(viewerRole) &&
    (isGlobalRole(viewerRole) || (auth.colegioId && clone.colegioId === auth.colegioId));

  if (!isViewerCollegeAdmin) {
    delete clone.password;
  }

  return clone;
}
