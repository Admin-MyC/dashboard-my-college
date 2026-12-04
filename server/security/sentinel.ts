import crypto from 'crypto';
import net from 'net';
import type { Request, Response, NextFunction } from 'express';
import {
  SecurityAlertModel,
  BlockedIpModel,
  SecuritySentinelConfigModel,
  UserModel,
  ActiveSessionModel,
} from '../models/schemas.js';
import { isDBConnected, withDBTimeout } from '../db/connection.js';
import { safeString, revokeSessionId, type AuthenticatedRequest } from './sessionAuth.js';
import { decryptDeepText, isDataEncryptionEnabled } from './dataEncryption.js';

export type SentinelAlertType =
  | 'fuerza_bruta'
  | 'inyeccion_nosql'
  | 'acceso_no_autorizado'
  | 'robo_informacion'
  | 'conflicto_sesion'
  | 'eliminacion_masiva'
  | 'escaneo_anomalias'
  | 'simulacro';

export type SentinelSeverity = 'baja' | 'media' | 'alta' | 'critica';
export type SentinelAlertStatus = 'activa' | 'resuelta' | 'cancelada';

export interface SecurityAlertRecord {
  id: string;
  tipo: SentinelAlertType;
  severidad: SentinelSeverity;
  estado: SentinelAlertStatus;
  titulo: string;
  descripcion: string;
  ip: string;
  sitioOrigen?: string;
  ubicacionAproximada?: string;
  usuarioObjetivo: string;
  colegioId: string;
  endpoint: string;
  detalles: Record<string, any>;
  conteoEventos: number;
  emailEnviado: boolean;
  emailDestinatarios: string[];
  emailModo: string;
  accionAplicada: string;
  notaResolucion: string;
  resueltoPor: string;
  resueltoEn: string;
  detectadoEn: string;
  timestamp: number;
}

export interface BlockedIpRecord {
  ip: string;
  motivo: string;
  alertId: string;
  bloqueadoPor: string;
  bloqueadoEn: string;
  expiraEn: number;
}

export interface SentinelConfig {
  id: string;
  enabled: boolean;
  autoBlockOnCritical: boolean;
  emailAlertsEnabled: boolean;
  failedLoginThreshold: number;
  unauthorizedBurstThreshold: number;
  bulkDeleteThreshold: number;
  customAlertEmails: string[];
  lastScanAt: string;
  actualizadoPor: string;
}

export interface EmailDispatcher {
  (params: {
    to: string | string[];
    subject: string;
    text?: string;
    html?: string;
    colegioNombre?: string;
  }): Promise<{ success?: boolean; mode?: string; message?: string }>;
}

export interface ActiveSessionHooks {
  listSessions: () => Promise<any[]>;
  deleteSessionsForUser: (key: string) => Promise<string[]>;
  deleteSessionsForIp: (ip: string) => Promise<string[]>;
}

const DEFAULT_CONFIG: SentinelConfig = {
  id: 'global-sentinel',
  enabled: true,
  autoBlockOnCritical: false,
  emailAlertsEnabled: true,
  failedLoginThreshold: 10,
  unauthorizedBurstThreshold: 10,
  bulkDeleteThreshold: 8,
  customAlertEmails: [],
  lastScanAt: '',
  actualizadoPor: 'Sistema',
};

let currentConfig: SentinelConfig = { ...DEFAULT_CONFIG };
let configHydratedFromDb = false;

const inMemoryAlerts: SecurityAlertRecord[] = [];
const blockedIpsMap = new Map<string, BlockedIpRecord>();

// Sliding windows for real-threat telemetry
const failedLoginWindows = new Map<
  string,
  { timestamps: number[]; users: Set<string>; lastUser: string }
>();
const unauthorizedWindows = new Map<string, { timestamps: number[]; endpoints: string[] }>();
const tamperedTokenWindows = new Map<string, { timestamps: number[]; endpoints: string[] }>();
const tenantProbeWindows = new Map<string, { timestamps: number[]; endpoints: string[] }>();
const privilegeEscalationWindows = new Map<string, { timestamps: number[]; endpoints: string[] }>();
const exfiltrationWindows = new Map<string, { timestamps: number[]; endpoints: Set<string> }>();
const bulkDeleteWindows = new Map<string, { timestamps: number[]; actor: string }>();
const alertCooldownMap = new Map<string, number>();

let emailDispatcherRef: EmailDispatcher | null = null;
let sessionHooksRef: ActiveSessionHooks | null = null;

export function registerSentinelDependencies(deps: {
  dispatchEmail: EmailDispatcher;
  sessionHooks: ActiveSessionHooks;
}) {
  emailDispatcherRef = deps.dispatchEmail;
  sessionHooksRef = deps.sessionHooks;
}

export function extractClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  if (Array.isArray(fwd) && fwd.length > 0) {
    return String(fwd[0]).split(',')[0].trim();
  }
  return String(req.ip || req.socket?.remoteAddress || '127.0.0.1').trim();
}

export function extractClientSite(req: Request): string {
  const originHeader = safeString(req.headers.origin);
  const refererHeader = safeString(req.headers.referer);
  const rawSource = originHeader || refererHeader;
  if (rawSource) {
    try {
      const parsed = new URL(rawSource);
      if (parsed.host) return parsed.host.toLowerCase();
    } catch {
      return rawSource.slice(0, 120).toLowerCase();
    }
  }
  const forwardedHost = safeString(req.headers['x-forwarded-host']);
  if (forwardedHost) return forwardedHost.split(',')[0].trim().toLowerCase();
  return safeString(req.headers.host).toLowerCase() || 'origen-directo';
}

export function isLoopbackIp(ip: string): boolean {
  const clean = normalizeIpForGeo(ip).toLowerCase();
  return clean === '127.0.0.1' || clean === '::1' || clean === 'localhost';
}

export interface ProxyGeoHint {
  ciudad?: string;
  region?: string;
  pais?: string;
}

export function extractProxyGeoHint(req?: Request): ProxyGeoHint | undefined {
  if (!req || !req.headers) return undefined;
  const h = req.headers;
  const ciudad = safeString(
    h['x-appengine-city'] || h['x-vercel-ip-city'] || h['cf-ipcity']
  );
  const region = safeString(
    h['x-appengine-region'] || h['x-vercel-ip-country-region']
  );
  const pais = safeString(
    h['x-appengine-country'] || h['x-vercel-ip-country'] || h['cf-ipcountry']
  );
  if (!ciudad && !region && !pais) return undefined;
  return {
    ...(ciudad ? { ciudad: decodeURIComponentSafe(ciudad) } : {}),
    ...(region ? { region: decodeURIComponentSafe(region) } : {}),
    ...(pais ? { pais: pais.toUpperCase() } : {}),
  };
}

function decodeURIComponentSafe(val: string): string {
  try {
    return decodeURIComponent(val);
  } catch {
    return val;
  }
}

export function normalizeIpForGeo(rawIp: string): string {
  let clean = safeString(rawIp);
  if (!clean) return '';
  if (clean.toLowerCase().startsWith('::ffff:')) {
    clean = clean.slice(7);
  }
  // Strip IPv4 port if attached (e.g. "189.203.10.5:443")
  if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(clean)) {
    clean = clean.split(':')[0];
  }
  return clean;
}

function isPrivateOrReservedIp(ip: string): boolean {
  const clean = normalizeIpForGeo(ip).toLowerCase();
  if (!clean || clean === 'localhost' || clean === 'desconocida') return true;
  const ipVer = net.isIP(clean);
  if (ipVer === 0) return true;

  if (ipVer === 4) {
    const parts = clean.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b, c] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // Link-local / metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
    if (a === 192 && b === 168) return true; // RFC1918
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // TEST-NET-1
    if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return true; // Benchmark / TEST-NET-2
    if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
    if (a >= 224) return true; // Multicast / reserved
    return false;
  }

  // IPv6 loopback, link-local, or Unique Local Address (fc00::/7)
  if (clean === '::1' || clean === '::') return true;
  if (clean.startsWith('fe80:') || clean.startsWith('fc') || clean.startsWith('fd')) {
    return true;
  }
  return false;
}

const geoLookupCache = new Map<
  string,
  { summary: string; details: Record<string, any>; cachedAt: number }
>();

export async function resolveApproximateGeoLocation(
  rawIp: string,
  proxyHint?: ProxyGeoHint
): Promise<{ summary: string; details: Record<string, any> }> {
  const cleanIp = normalizeIpForGeo(rawIp);

  if (isPrivateOrReservedIp(cleanIp)) {
    if (proxyHint && (proxyHint.ciudad || proxyHint.region || proxyHint.pais)) {
      const hintParts = [proxyHint.ciudad, proxyHint.region, proxyHint.pais].filter(Boolean);
      const summary = `${hintParts.join(', ')} (Ubicación aproximada vía proxy de red)`;
      return {
        summary,
        details: {
          ...proxyHint,
          esAproximada: true,
          fuente: 'proxy_headers',
        },
      };
    }
    return {
      summary: 'Red privada / local (sin ubicación geográfica pública)',
      details: { esPrivada: true, esAproximada: true },
    };
  }

  const now = Date.now();
  const cached = geoLookupCache.get(cleanIp);
  if (cached && now - cached.cachedAt < 6 * 3600 * 1000) {
    return { summary: cached.summary, details: cached.details };
  }

  // Strictly validated public IPv4/IPv6 queried only against fixed HTTPS geolocation provider
  try {
    const resp = await fetch(`https://ipwho.is/${encodeURIComponent(cleanIp)}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(1500),
    });

    if (resp.ok) {
      const data: any = await resp.json();
      if (data && data.success !== false) {
        const ciudad = safeString(data.city);
        const region = safeString(data.region || data.region_code);
        const pais = safeString(data.country);
        const codigoPostal = safeString(data.postal);
        const isp = safeString(data.connection?.isp || data.connection?.org);
        const lat = Number(data.latitude);
        const lon = Number(data.longitude);
        const hasCoords = Number.isFinite(lat) && Number.isFinite(lon);

        const placeParts = [ciudad, region, pais].filter(Boolean);
        let summary = placeParts.length > 0 ? placeParts.join(', ') : `IP Pública ${cleanIp}`;
        if (codigoPostal) summary += ` · C.P. aprox. ${codigoPostal}`;
        if (isp) summary += ` · Red/ISP: ${isp}`;
        if (hasCoords) summary += ` (${lat.toFixed(4)}, ${lon.toFixed(4)})`;

        const details: Record<string, any> = {
          ciudad,
          region,
          pais,
          codigoPostal,
          isp,
          ...(hasCoords ? { latitud: Number(lat.toFixed(5)), longitud: Number(lon.toFixed(5)) } : {}),
          esAproximada: true,
          fuente: 'ip_geolocation',
        };

        if (geoLookupCache.size >= 500) {
          const oldestKey = geoLookupCache.keys().next().value;
          if (oldestKey) geoLookupCache.delete(oldestKey);
        }
        geoLookupCache.set(cleanIp, { summary, details, cachedAt: now });
        return { summary, details };
      }
    }
  } catch {
    // Fallback cleanly below
  }

  if (proxyHint && (proxyHint.ciudad || proxyHint.region || proxyHint.pais)) {
    const hintParts = [proxyHint.ciudad, proxyHint.region, proxyHint.pais].filter(Boolean);
    return {
      summary: `${hintParts.join(', ')} (Ubicación aproximada vía proxy)`,
      details: { ...proxyHint, esAproximada: true, fuente: 'proxy_headers' },
    };
  }

  return {
    summary: `IP pública ${cleanIp} (geolocalización no disponible temporalmente)`,
    details: { esAproximada: true },
  };
}

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function getConfig(): Promise<SentinelConfig> {
  if (!configHydratedFromDb && isDBConnected()) {
    try {
      const doc: any = await withDBTimeout(
        SecuritySentinelConfigModel.findOne({ id: 'global-sentinel' }).lean(),
        2000,
        'sentinel getConfig'
      );
      if (doc) {
        const dbFailed = Number(doc.failedLoginThreshold);
        const dbUnauth = Number(doc.unauthorizedBurstThreshold);
        currentConfig = {
          ...DEFAULT_CONFIG,
          enabled: doc.enabled !== false,
          autoBlockOnCritical: Boolean(doc.autoBlockOnCritical),
          emailAlertsEnabled: doc.emailAlertsEnabled !== false,
          // Upgrade legacy low defaults (4/5) to real-threat defaults (10) so typos never spam alerts
          failedLoginThreshold: !dbFailed || dbFailed <= 5 ? 10 : Math.min(Math.max(dbFailed, 5), 50),
          unauthorizedBurstThreshold: !dbUnauth || dbUnauth <= 5 ? 10 : Math.min(Math.max(dbUnauth, 5), 50),
          bulkDeleteThreshold: Number(doc.bulkDeleteThreshold) || 8,
          customAlertEmails: Array.isArray(doc.customAlertEmails) ? doc.customAlertEmails : [],
          lastScanAt: doc.lastScanAt || '',
          actualizadoPor: doc.actualizadoPor || 'Sistema',
        };
      }
      configHydratedFromDb = true;
    } catch {
      // keep in-memory config
    }
  }
  return currentConfig;
}

async function hydrateBlockedIpsFromDb(): Promise<void> {
  if (!isDBConnected()) return;
  try {
    const now = Date.now();
    const docs: any[] = await withDBTimeout(
      BlockedIpModel.find({ expiraEn: { $gt: now } }).lean(),
      2000,
      'sentinel hydrateBlockedIps'
    );
    blockedIpsMap.clear();
    for (const d of docs) {
      if (d.ip && !isLoopbackIp(d.ip)) {
        blockedIpsMap.set(String(d.ip).trim(), {
          ip: String(d.ip).trim(),
          motivo: String(d.motivo || ''),
          alertId: String(d.alertId || ''),
          bloqueadoPor: String(d.bloqueadoPor || ''),
          bloqueadoEn: String(d.bloqueadoEn || ''),
          expiraEn: Number(d.expiraEn) || now + 86400000,
        });
      }
    }
  } catch {
    // ignore transient DB error
  }
}

async function getSentinelRecipientEmails(): Promise<string[]> {
  const cfg = await getConfig();
  const emails = new Set<string>();
  for (const e of cfg.customAlertEmails || []) {
    const clean = safeString(e).toLowerCase();
    if (clean.includes('@')) emails.add(clean);
  }

  if (isDBConnected()) {
    try {
      const targetUsers: any[] = await withDBTimeout(
        UserModel.find({
          rol: { $in: ['superusuario', 'soporte'] },
          activo: { $ne: false },
        }).lean(),
        2500,
        'sentinel getSentinelRecipientEmails'
      );
      for (const u of targetUsers) {
        const decEmail = decryptDeepText(String(u.correo || '')).trim().toLowerCase();
        if (decEmail.includes('@')) {
          emails.add(decEmail);
        }
      }
    } catch {
      // ignore
    }
  }

  if (emails.size === 0) {
    emails.add('superadmin@mycollege.edu');
    emails.add('soporte@mycollege.edu');
  }
  return Array.from(emails);
}

async function dispatchAlertEmail(alert: SecurityAlertRecord): Promise<{
  sent: boolean;
  recipients: string[];
  mode: string;
}> {
  const cfg = await getConfig();
  if (!cfg.emailAlertsEnabled || !emailDispatcherRef) {
    return { sent: false, recipients: [], mode: 'disabled' };
  }

  try {
    const recipients = await getSentinelRecipientEmails();
    const sevLabel = alert.severidad.toUpperCase();
    const siteLabel = alert.sitioOrigen || alert.detalles?.sitioOrigen || '';
    const geoLabel = alert.ubicacionAproximada || alert.detalles?.geo?.summary || '';
    const lat = Number(alert.detalles?.geo?.latitud);
    const lon = Number(alert.detalles?.geo?.longitud);
    const hasCoords = Number.isFinite(lat) && Number.isFinite(lon);
    const mapsUrl = hasCoords ? `https://www.google.com/maps?q=${lat},${lon}` : '';

    const subject = `[ALERTA VIGILANTE - ${sevLabel}] ${alert.titulo}`;
    const text = [
      `Vigilante de Seguridad 24/7 — Superusuario y Soporte`,
      `Severidad: ${sevLabel}`,
      `Tipo de Amenaza: ${alert.tipo}`,
      `Descripción: ${alert.descripcion}`,
      alert.ip ? `Dirección IP: ${alert.ip}` : '',
      geoLabel ? `Ubicación física aproximada (por IP): ${geoLabel}` : '',
      mapsUrl ? `Mapa de zona aproximada: ${mapsUrl}` : '',
      siteLabel ? `Sitio / Origen: ${siteLabel}` : '',
      alert.usuarioObjetivo ? `Usuario / Actor Involucrado: ${alert.usuarioObjetivo}` : '',
      alert.endpoint ? `Ruta / Endpoint: ${alert.endpoint}` : '',
      `Eventos detectados: ${alert.conteoEventos}`,
      `Fecha y hora: ${alert.detectadoEn}`,
      ``,
      `Nota: La geolocalización por IP muestra la ciudad/zona y proveedor de red aproximados desde donde proviene la conexión.`,
      `Ingresa al apartado Auditoría de Seguridad (Superusuario o Soporte) para bloquear la IP, cerrar sesiones, suspender la cuenta o resolver la alerta.`,
    ]
      .filter(Boolean)
      .join('\n');

    const html = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #fecdd3; border-radius: 10px; background: #ffffff; color: #0f172a; overflow: hidden;">
        <div style="background: #881337; color: #ffffff; padding: 18px 24px;">
          <div style="font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; color: #fda4af; font-weight: 700;">Vigilante de Seguridad 24/7 · Superusuario y Soporte</div>
          <div style="font-size: 17px; font-weight: 800; margin-top: 4px;">[${escapeHtml(sevLabel)}] ${escapeHtml(alert.titulo)}</div>
        </div>
        <div style="padding: 22px 24px; font-size: 14px; line-height: 1.55;">
          <p style="margin: 0 0 14px;">${escapeHtml(alert.descripcion)}</p>
          <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px 16px; font-size: 13px;">
            <div><strong>IP origen:</strong> ${escapeHtml(alert.ip || 'No identificada')}</div>
            ${geoLabel ? `<div><strong>Ubicación aprox. (IP):</strong> ${escapeHtml(geoLabel)}${mapsUrl ? ` · <a href="${escapeHtml(mapsUrl)}" target="_blank" rel="noopener noreferrer">Ver zona aprox. en mapa</a>` : ''}</div>` : ''}
            ${siteLabel ? `<div><strong>Sitio / Origen:</strong> ${escapeHtml(siteLabel)}</div>` : ''}
            <div><strong>Usuario / Actor:</strong> ${escapeHtml(alert.usuarioObjetivo || 'No especificado')}</div>
            <div><strong>Endpoint:</strong> ${escapeHtml(alert.endpoint || 'N/A')}</div>
            <div><strong>Conteo de eventos:</strong> ${alert.conteoEventos}</div>
            <div><strong>Detectado:</strong> ${escapeHtml(alert.detectadoEn)}</div>
          </div>
          <p style="margin: 16px 0 0; font-size: 13px; color: #475569;">
            Abre el panel <strong>Auditoría de Seguridad</strong> desde tu cuenta de <strong>Superusuario</strong> o <strong>Soporte</strong> para bloquear la IP, cerrar la sesión comprometida, suspender la cuenta o resolver la alerta.
          </p>
        </div>
      </div>
    `;

    const result = await emailDispatcherRef({
      to: recipients,
      subject,
      text,
      html,
      colegioNombre: 'Vigilante de Seguridad My College',
    });

    return {
      sent: Boolean(result?.success && result?.mode === 'smtp'),
      recipients,
      mode: String(result?.mode || 'local_inbox_only'),
    };
  } catch {
    return { sent: false, recipients: [], mode: 'smtp_error_fallback' };
  }
}

export async function blockIpAddress(params: {
  ip: string;
  motivo: string;
  alertId?: string;
  actor: string;
  durationHours?: number;
}): Promise<{ ok: boolean; error?: string; record?: BlockedIpRecord }> {
  const cleanIp = safeString(params.ip);
  if (!cleanIp || cleanIp.length > 64) {
    return { ok: false, error: 'Dirección IP inválida.' };
  }
  if (isLoopbackIp(cleanIp)) {
    return {
      ok: false,
      error: 'Por seguridad del servidor no se puede bloquear la dirección IP local (loopback).',
    };
  }

  const hours = Math.min(Math.max(Number(params.durationHours) || 24, 1), 720);
  const now = Date.now();
  const record: BlockedIpRecord = {
    ip: cleanIp,
    motivo: safeString(params.motivo) || 'Amenaza detectada por el Vigilante 24/7',
    alertId: safeString(params.alertId),
    bloqueadoPor: safeString(params.actor) || 'Superusuario / Soporte',
    bloqueadoEn: new Date(now).toISOString(),
    expiraEn: now + hours * 3600 * 1000,
  };

  blockedIpsMap.set(cleanIp, record);

  if (isDBConnected()) {
    try {
      await withDBTimeout(
        BlockedIpModel.findOneAndUpdate(
          { ip: cleanIp },
          { $set: record },
          { upsert: true, new: true }
        ),
        2500,
        'sentinel blockIp'
      );
    } catch {}
  }

  return { ok: true, record };
}

export async function unblockSentinelIp(ip: string): Promise<boolean> {
  const cleanIp = safeString(ip);
  if (!cleanIp) return false;
  blockedIpsMap.delete(cleanIp);
  if (isDBConnected()) {
    try {
      await withDBTimeout(
        BlockedIpModel.deleteOne({ ip: cleanIp }),
        2500,
        'sentinel unblockIp'
      );
    } catch {}
  }
  return true;
}

export async function createOrEscalateAlert(params: {
  tipo: SentinelAlertType;
  severidad: SentinelSeverity;
  titulo: string;
  descripcion: string;
  ip?: string;
  sitioOrigen?: string;
  ubicacionAproximada?: string;
  proxyGeoHint?: ProxyGeoHint;
  usuarioObjetivo?: string;
  colegioId?: string;
  endpoint?: string;
  detalles?: Record<string, any>;
  dedupeKey?: string;
  cooldownMs?: number;
  forceEmail?: boolean;
}): Promise<SecurityAlertRecord | null> {
  const cfg = await getConfig();
  if (!cfg.enabled && params.tipo !== 'simulacro' && params.tipo !== 'escaneo_anomalias') {
    return null;
  }

  const now = Date.now();
  const dedupeKey =
    params.dedupeKey ||
    `${params.tipo}|${params.ip || 'noip'}|${params.usuarioObjetivo || 'nouser'}`;
  const cooldownMs = params.cooldownMs ?? 180_000;
  const lastAlertAt = alertCooldownMap.get(dedupeKey) || 0;

  if (now - lastAlertAt < cooldownMs) {
    let existingAlert = inMemoryAlerts.find(
      (a) =>
        a.estado === 'activa' &&
        a.tipo === params.tipo &&
        a.ip === (params.ip || '') &&
        a.usuarioObjetivo === (params.usuarioObjetivo || '') &&
        now - a.timestamp < cooldownMs
    );

    if (!existingAlert && isDBConnected()) {
      try {
        const dbDoc: any = await withDBTimeout(
          SecurityAlertModel.findOne({
            estado: 'activa',
            tipo: params.tipo,
            ip: params.ip || '',
            usuarioObjetivo: params.usuarioObjetivo || '',
            timestamp: { $gt: now - cooldownMs },
          }).lean(),
          1500,
          'sentinel findRecentAlert'
        );
        if (dbDoc) existingAlert = dbDoc as SecurityAlertRecord;
      } catch {}
    }

    if (existingAlert) {
      const nextCount = (existingAlert.conteoEventos || 1) + 1;
      existingAlert.conteoEventos = nextCount;
      existingAlert.timestamp = now;
      if (params.severidad === 'critica' && existingAlert.severidad !== 'critica') {
        existingAlert.severidad = 'critica';
      }
      if (isDBConnected()) {
        SecurityAlertModel.updateOne(
          { id: existingAlert.id },
          {
            $set: {
              conteoEventos: nextCount,
              severidad: existingAlert.severidad,
              timestamp: now,
            },
          }
        )
          .exec()
          .catch(() => {});
      }
      return existingAlert;
    }
  }

  alertCooldownMap.set(dedupeKey, now);

  const sitioClean = safeString(params.sitioOrigen || params.detalles?.sitioOrigen || '').slice(
    0,
    140
  );
  const ipClean = safeString(params.ip || '').slice(0, 64);

  let resolvedGeo = { summary: '', details: {} as Record<string, any> };
  if (params.ubicacionAproximada) {
    resolvedGeo = {
      summary: safeString(params.ubicacionAproximada).slice(0, 240),
      details: { ...(params.detalles?.geo || {}), esAproximada: true },
    };
  } else if (ipClean) {
    resolvedGeo = await resolveApproximateGeoLocation(ipClean, params.proxyGeoHint);
  }

  const alert: SecurityAlertRecord = {
    id: `sec_${now}_${crypto.randomBytes(3).toString('hex')}`,
    tipo: params.tipo,
    severidad: params.severidad,
    estado: 'activa',
    titulo: safeString(params.titulo).slice(0, 180),
    descripcion: safeString(params.descripcion).slice(0, 800),
    ip: ipClean,
    sitioOrigen: sitioClean,
    ubicacionAproximada: resolvedGeo.summary,
    usuarioObjetivo: safeString(params.usuarioObjetivo || '').slice(0, 140),
    colegioId: safeString(params.colegioId || 'global').slice(0, 80),
    endpoint: safeString(params.endpoint || '').slice(0, 180),
    detalles: {
      ...(params.detalles || {}),
      ...(sitioClean ? { sitioOrigen: sitioClean } : {}),
      ...(resolvedGeo.summary ? { geo: { summary: resolvedGeo.summary, ...resolvedGeo.details } } : {}),
    },
    conteoEventos: 1,
    emailEnviado: false,
    emailDestinatarios: [],
    emailModo: '',
    accionAplicada: '',
    notaResolucion: '',
    resueltoPor: '',
    resueltoEn: '',
    detectadoEn: new Date(now).toISOString(),
    timestamp: now,
  };

  if (cfg.emailAlertsEnabled || params.forceEmail) {
    const emailRes = await dispatchAlertEmail(alert);
    alert.emailEnviado = emailRes.sent;
    alert.emailDestinatarios = emailRes.recipients;
    alert.emailModo = emailRes.mode;
  }

  if (
    cfg.autoBlockOnCritical &&
    alert.severidad === 'critica' &&
    alert.tipo !== 'simulacro' &&
    alert.ip &&
    !isLoopbackIp(alert.ip)
  ) {
    const blocked = await blockIpAddress({
      ip: alert.ip,
      motivo: `Auto-bloqueo crítico: ${alert.titulo}`,
      alertId: alert.id,
      actor: 'Vigilante Automático 24/7',
      durationHours: 24,
    });
    if (blocked.ok) {
      alert.accionAplicada = `IP ${alert.ip} bloqueada automáticamente por 24h`;
    }
  }

  inMemoryAlerts.unshift(alert);
  if (inMemoryAlerts.length > 200) inMemoryAlerts.length = 200;

  if (isDBConnected()) {
    try {
      await withDBTimeout(
        SecurityAlertModel.create(alert),
        2500,
        'sentinel createAlert'
      );
    } catch (e) {
      console.warn('[Sentinel] Error guardando alerta en MongoDB:', e);
    }
  }

  return alert;
}

// --- Real-Threat Automatic Event Recorders ---

/**
 * Detecta intentos masivos de entrada desde la misma dirección IP o el mismo sitio/origen
 * (fuerza bruta sobre una cuenta o credential stuffing / spray contra múltiples usuarios).
 */
export async function recordFailedLoginEvent(params: {
  ip: string;
  site?: string;
  proxyGeoHint?: ProxyGeoHint;
  username: string;
  code: string;
  endpoint?: string;
}) {
  const cfg = await getConfig();
  if (!cfg.enabled) return;

  const ip = safeString(params.ip) || 'desconocida';
  const site = safeString(params.site) || 'origen-directo';
  const username = safeString(params.username) || 'desconocido';
  const now = Date.now();
  const windowMs = 5 * 60 * 1000;

  // 1) Track per IP (total failures & distinct target accounts)
  const ipKey = `ip_only|${ip}`;
  const ipEntry = failedLoginWindows.get(ipKey) || {
    timestamps: [],
    users: new Set<string>(),
    lastUser: username,
  };
  ipEntry.timestamps = ipEntry.timestamps.filter((t) => now - t < windowMs);
  ipEntry.timestamps.push(now);
  ipEntry.users.add(username.toLowerCase());
  ipEntry.lastUser = username;
  failedLoginWindows.set(ipKey, ipEntry);

  // 2) Track per attacking site / Origin header (when distinct from local direct calls)
  const hasExplicitSite = Boolean(site && site !== 'origen-directo');
  let siteCount = 0;
  let siteDistinctUsers = 0;
  if (hasExplicitSite) {
    const siteKey = `site_only|${site}`;
    const siteEntry = failedLoginWindows.get(siteKey) || {
      timestamps: [],
      users: new Set<string>(),
      lastUser: username,
    };
    siteEntry.timestamps = siteEntry.timestamps.filter((t) => now - t < windowMs);
    siteEntry.timestamps.push(now);
    siteEntry.users.add(username.toLowerCase());
    siteEntry.lastUser = username;
    failedLoginWindows.set(siteKey, siteEntry);
    siteCount = siteEntry.timestamps.length;
    siteDistinctUsers = siteEntry.users.size;
  }

  const threshold = Math.max(5, cfg.failedLoginThreshold || 10);
  const ipCount = ipEntry.timestamps.length;
  const maxCount = Math.max(ipCount, siteCount);
  const distinctTargets = Math.max(ipEntry.users.size, siteDistinctUsers);

  // Trigger ONLY on massive login attack (>= threshold attempts in 5 min) OR multi-account spray (>= 5 distinct accounts & >= 6 attempts)
  const isMassiveIpOrSite = maxCount >= threshold;
  const isAccountSpray = distinctTargets >= 5 && maxCount >= 6;

  if (isMassiveIpOrSite || isAccountSpray) {
    const severidad: SentinelSeverity =
      maxCount >= threshold * 2 || isAccountSpray ? 'critica' : 'alta';
    const isSiteTrigger = siteCount > ipCount;
    await createOrEscalateAlert({
      tipo: 'fuerza_bruta',
      severidad,
      titulo: isAccountSpray
        ? `Ataque masivo a múltiples cuentas (${distinctTargets} usuarios / ${maxCount} intentos)`
        : `Intentos masivos de acceso desde misma ${isSiteTrigger ? 'dirección/sitio' : 'IP'} (${maxCount} en 5 min)`,
      descripcion: `El Vigilante detectó ${maxCount} intentos masivos fallidos de entrada (${params.code}) provenientes de la IP ${ip}${hasExplicitSite ? ` (sitio/origen: ${site})` : ''} probando ${distinctTargets} cuenta(s), última cuenta objetivo "${username}".`,
      ip,
      sitioOrigen: site,
      proxyGeoHint: params.proxyGeoHint,
      usuarioObjetivo: distinctTargets > 2 ? `${username} (+${distinctTargets - 1} cuentas)` : username,
      endpoint: params.endpoint || '/api/auth/login',
      detalles: {
        code: params.code,
        intentosEnVentana: maxCount,
        cuentasDistintas: distinctTargets,
        sitioOrigen: site,
      },
      dedupeKey: `fuerza_bruta|${ip}|${site}`,
    });
  }
}

/**
 * Los accesos normales y conflictos de sesión concurrente NO son amenazas reales;
 * se mantienen únicamente como registro informativo fuera del Vigilante.
 */
export async function recordSessionConflictEvent(_params: {
  ip: string;
  username: string;
  userId: string;
  existingDevice?: string;
}) {
  return;
}

// --- Database Injection & Exploit Path Detection ---

const BINARY_OR_MEDIA_FIELD_RE =
  /^(foto|avatar|escudo|escudoUrl|imagen|image|archivo|archivosAdjuntos|evidencia|comprobante|dataUrl|html|cuerpoHtml|logo|firma|qr|qrCode)$/i;

const DB_INJECTION_STRING_PATTERNS: { label: string; regex: RegExp }[] = [
  { label: 'NoSQL JSON operator', regex: /\{\s*["']\$(?:ne|gt|gte|lt|lte|where|regex|in|nin|or|and|expr|function)["']\s*:/i },
  { label: 'NoSQL $where JS', regex: /\$where\s*:\s*["'`]/i },
  { label: 'SQL UNION SELECT', regex: /\bunion\s+(?:all\s+)?select\b/i },
  { label: 'SQL tautology injection', regex: /(?:'|"|%27|%22)\s*(?:or|and)\s+(?:\d+\s*=\s*\d+|['"][^'"]*['"]\s*=\s*['"][^'"]*['"]|true)/i },
  { label: 'SQL stacked query / drop', regex: /;\s*(?:drop\s+table|delete\s+from|truncate\s+table|alter\s+table|insert\s+into|update\s+\w+\s+set)\b/i },
  { label: 'SQL time-based blind', regex: /\b(?:waitfor\s+delay|pg_sleep|benchmark\s*\()\b|\bsleep\s*\(\s*\d+\s*\)/i },
  { label: 'XSS script injection', regex: /<\s*script\b[^>]*>|javascript\s*:\s*[a-z0-9_($]/i },
];

function detectInjectionPayloads(
  obj: unknown,
  depth = 0,
  parentKey = ''
): string[] {
  if (depth > 8 || obj === null || obj === undefined) return [];

  if (typeof obj === 'string') {
    if (BINARY_OR_MEDIA_FIELD_RE.test(parentKey) || obj.startsWith('data:image/')) {
      return [];
    }
    const val = obj.length > 4000 ? obj.slice(0, 4000) : obj;
    const matches: string[] = [];
    for (const pat of DB_INJECTION_STRING_PATTERNS) {
      if (pat.regex.test(val)) {
        matches.push(pat.label);
        if (matches.length >= 4) break;
      }
    }
    return matches;
  }

  if (typeof obj !== 'object') return [];
  const findings: string[] = [];

  if (Array.isArray(obj)) {
    for (const item of obj) {
      findings.push(...detectInjectionPayloads(item, depth + 1, parentKey));
      if (findings.length >= 5) break;
    }
    return findings;
  }

  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (
      k.startsWith('$') ||
      k === '__proto__' ||
      k === 'constructor' ||
      k === 'prototype' ||
      k.includes('__proto__')
    ) {
      findings.push(k);
    } else {
      findings.push(...detectInjectionPayloads(v, depth + 1, k));
    }
    if (findings.length >= 5) break;
  }
  return findings;
}

const HACKING_EXPLOIT_PATH_PATTERNS = [
  /\/\.env(?:\b|$)/i,
  /\/\.git(?:\/|$)/i,
  /\/wp-admin/i,
  /\/wp-login/i,
  /\/phpmyadmin/i,
  /\/etc\/passwd/i,
  /\/proc\/self/i,
  /\/actuator(?:\/|$)/i,
  /\/cgi-bin\//i,
  /eval-stdin\.php/i,
  /(?:\.\.%2f|\.\.\/){2,}/i,
];

// --- Express Middlewares ---

export async function sentinelIpBlockMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const clientIp = extractClientIp(req);
  if (isLoopbackIp(clientIp)) {
    next();
    return;
  }

  let blocked = blockedIpsMap.get(clientIp);
  if (!blocked && isDBConnected()) {
    try {
      const dbBlocked: any = await withDBTimeout(
        BlockedIpModel.findOne({ ip: clientIp, expiraEn: { $gt: Date.now() } }).lean(),
        800,
        'sentinel checkIpBlock'
      );
      if (dbBlocked) {
        blocked = {
          ip: dbBlocked.ip,
          motivo: dbBlocked.motivo || '',
          alertId: dbBlocked.alertId || '',
          bloqueadoPor: dbBlocked.bloqueadoPor || '',
          bloqueadoEn: dbBlocked.bloqueadoEn || '',
          expiraEn: Number(dbBlocked.expiraEn),
        };
        blockedIpsMap.set(clientIp, blocked);
      }
    } catch {}
  }

  if (blocked) {
    if (Date.now() > blocked.expiraEn) {
      void unblockSentinelIp(clientIp);
      next();
      return;
    }
    res.status(403).json({
      success: false,
      code: 'IP_BLOCKED_BY_SENTINEL',
      error: 'Acceso bloqueado temporalmente por el Vigilante de Seguridad institucional.',
    });
    return;
  }

  next();
}

export function sentinelNoSqlProbeMiddleware(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  const ip = extractClientIp(req);
  const site = extractClientSite(req);
  const proxyGeoHint = extractProxyGeoHint(req);
  const rawUrl = req.originalUrl || req.path || '';

  // 1) Detect direct exploit / path-traversal / server-secret probing (Hacking attempt)
  const matchedExploitPath = HACKING_EXPLOIT_PATH_PATTERNS.find((re) => re.test(rawUrl));
  if (matchedExploitPath) {
    const actor = req.auth?.login || 'Anónimo';
    void createOrEscalateAlert({
      tipo: 'acceso_no_autorizado',
      severidad: 'critica',
      titulo: `Intento de hackeo / escaneo de ruta sensible (${req.path})`,
      descripcion: `El Vigilante bloqueó un intento de exploración de vulnerabilidades hacia "${rawUrl}" desde la IP ${ip} (${site}).`,
      ip,
      sitioOrigen: site,
      proxyGeoHint,
      usuarioObjetivo: actor,
      endpoint: rawUrl,
      detalles: { patron: String(matchedExploitPath), metodo: req.method, sitioOrigen: site },
      dedupeKey: `hack_probe|${ip}|${req.path}`,
    });
    res.status(403).json({
      success: false,
      code: 'HACK_PROBE_BLOCKED',
      error: 'Acceso bloqueado por el Vigilante de Seguridad.',
    });
    return;
  }

  // 2) Detect & actively BLOCK NoSQL/SQL/XSS database injection probes in body, query & params
  const bodyProbes = req.body ? detectInjectionPayloads(req.body) : [];
  const queryProbes = req.query ? detectInjectionPayloads(req.query) : [];
  const paramProbes = req.params ? detectInjectionPayloads(req.params) : [];
  const allProbes = Array.from(new Set([...bodyProbes, ...queryProbes, ...paramProbes]));

  if (allProbes.length > 0) {
    const actor = req.auth?.login || safeString((req.body as any)?.username) || 'Anónimo';
    void createOrEscalateAlert({
      tipo: 'inyeccion_nosql',
      severidad: 'critica',
      titulo: `Intento de inyección a la base de datos bloqueado (${allProbes.slice(0, 3).join(', ')})`,
      descripcion: `El Vigilante interceptó y bloqueó una petición con carga de inyección (${allProbes.join(', ')}) dirigida a ${rawUrl} desde la IP ${ip} (${site}).`,
      ip,
      sitioOrigen: site,
      proxyGeoHint,
      usuarioObjetivo: actor,
      endpoint: rawUrl,
      detalles: { operadoresDetectados: allProbes, metodo: req.method, sitioOrigen: site },
      dedupeKey: `inyeccion_nosql|${ip}|${req.path}`,
    });
    res.status(403).json({
      success: false,
      code: 'MALICIOUS_PAYLOAD_BLOCKED',
      error: 'Petición bloqueada por el Vigilante de Seguridad: patrón de inyección detectado.',
    });
    return;
  }

  // 3) Detect repeated tampered/forged JWT tokens (Hacking attempt)
  if (req.tamperedAuthToken) {
    const now = Date.now();
    const tKey = `${ip}|${site}`;
    const entry = tamperedTokenWindows.get(tKey) || { timestamps: [], endpoints: [] };
    entry.timestamps = entry.timestamps.filter((t) => now - t < 5 * 60 * 1000);
    entry.timestamps.push(now);
    entry.endpoints = Array.from(new Set([...entry.endpoints, req.path])).slice(-6);
    tamperedTokenWindows.set(tKey, entry);

    if (entry.timestamps.length >= 3) {
      void createOrEscalateAlert({
        tipo: 'acceso_no_autorizado',
        severidad: 'critica',
        titulo: `Intento de hackeo con tokens manipulados o falsificados (${entry.timestamps.length})`,
        descripcion: `Se detectaron ${entry.timestamps.length} peticiones con tokens de autenticación alterados o con firma inválida desde la IP ${ip} (${site}).`,
        ip,
        sitioOrigen: site,
        proxyGeoHint,
        usuarioObjetivo: 'Token manipulado',
        endpoint: entry.endpoints.join(', '),
        detalles: { intentos: entry.timestamps.length, sitioOrigen: site },
        dedupeKey: `tampered_jwt|${ip}`,
      });
    }
  }

  next();
}

const SENSITIVE_DATA_READ_PATTERNS = [
  '/students',
  '/users',
  '/monthly-tuitions',
  '/grades',
  '/psychology',
  '/incidents',
  '/activity-logs',
  '/security/system-report-pdf',
  '/payments',
  '/bootstrap',
];

export function sentinelResponseMonitorMiddleware(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  const pathLower = (req.originalUrl || req.path || '').toLowerCase();
  if (pathLower.includes('/security/sentinel') || pathLower.includes('/health')) {
    next();
    return;
  }

  // Capture JSON error codes emitted by route handlers so Sentinel knows exact threat cause
  const origJson = res.json.bind(res);
  res.json = ((body: any) => {
    if (body && typeof body === 'object' && typeof body.code === 'string') {
      res.locals.sentinelResponseCode = body.code;
    }
    return origJson(body);
  }) as any;

  res.on('finish', () => {
    const status = res.statusCode;
    const responseCode = String(res.locals?.sentinelResponseCode || '');
    const ip = extractClientIp(req);
    const site = extractClientSite(req);
    const proxyGeoHint = extractProxyGeoHint(req);
    const now = Date.now();
    const actor = req.auth?.login || req.auth?.sub || 'Sin sesión válida';

    // 1) Detect repeated cross-tenant theft attempts (FORBIDDEN_TENANT)
    if (status === 403 && responseCode === 'FORBIDDEN_TENANT') {
      const tenantKey = `${ip}|${actor}`;
      const entry = tenantProbeWindows.get(tenantKey) || { timestamps: [], endpoints: [] };
      entry.timestamps = entry.timestamps.filter((t) => now - t < 5 * 60 * 1000);
      entry.timestamps.push(now);
      entry.endpoints = Array.from(new Set([...entry.endpoints, req.path])).slice(-6);
      tenantProbeWindows.set(tenantKey, entry);

      if (entry.timestamps.length >= 3) {
        void createOrEscalateAlert({
          tipo: 'robo_informacion',
          severidad: 'critica',
          titulo: `Intento de acceso / robo de información entre colegios (${entry.timestamps.length} bloqueos)`,
          descripcion: `El actor "${actor}" desde la IP ${ip} (${site}) intentó acceder repetidamente a datos de otros planteles fuera de su alcance (${entry.endpoints.join(', ')}).`,
          ip,
          sitioOrigen: site,
          proxyGeoHint,
          usuarioObjetivo: actor,
          endpoint: entry.endpoints.join(', '),
          detalles: { responseCode, count: entry.timestamps.length, sitioOrigen: site },
          dedupeKey: `robo_tenant|${ip}|${actor}`,
        });
      }
      return;
    }

    // 2) Detect privilege escalation attempts (FORBIDDEN_PRIVILEGE)
    if (status === 403 && responseCode === 'FORBIDDEN_PRIVILEGE') {
      const privKey = `${ip}|${actor}`;
      const entry = privilegeEscalationWindows.get(privKey) || { timestamps: [], endpoints: [] };
      entry.timestamps = entry.timestamps.filter((t) => now - t < 5 * 60 * 1000);
      entry.timestamps.push(now);
      entry.endpoints = Array.from(new Set([...entry.endpoints, req.path])).slice(-6);
      privilegeEscalationWindows.set(privKey, entry);

      if (entry.timestamps.length >= 3) {
        void createOrEscalateAlert({
          tipo: 'acceso_no_autorizado',
          severidad: 'critica',
          titulo: `Intento de escalamiento de privilegios (${entry.timestamps.length} bloqueos)`,
          descripcion: `Se detectaron ${entry.timestamps.length} intentos de modificar roles o permisos administrativos sin autorización por "${actor}" desde la IP ${ip}.`,
          ip,
          sitioOrigen: site,
          proxyGeoHint,
          usuarioObjetivo: actor,
          endpoint: entry.endpoints.join(', '),
          detalles: { responseCode, count: entry.timestamps.length, sitioOrigen: site },
          dedupeKey: `priv_esc|${ip}|${actor}`,
        });
      }
      return;
    }

    // 3) Monitor massive 401/403 bursts (hacking/scanning) skipping routine login endpoint
    const isLoginEndpoint = pathLower.endsWith('/auth/login') || pathLower.endsWith('/login');
    if ((status === 401 || status === 403) && !isLoginEndpoint) {
      const burstKey = `${ip}|${site}`;
      const entry = unauthorizedWindows.get(burstKey) || { timestamps: [], endpoints: [] };
      entry.timestamps = entry.timestamps.filter((t) => now - t < 5 * 60 * 1000);
      entry.timestamps.push(now);
      entry.endpoints = Array.from(new Set([...entry.endpoints, req.path])).slice(-6);
      unauthorizedWindows.set(burstKey, entry);

      const threshold = Math.max(5, currentConfig.unauthorizedBurstThreshold || 10);
      if (entry.timestamps.length >= threshold) {
        void createOrEscalateAlert({
          tipo: 'acceso_no_autorizado',
          severidad: entry.timestamps.length >= threshold * 2 ? 'critica' : 'alta',
          titulo: `Intento de hackeo: ráfaga de accesos denegados (${entry.timestamps.length} bloqueos 401/403)`,
          descripcion: `Se detectaron ${entry.timestamps.length} intentos rechazados contra rutas protegidas desde la IP ${ip} (sitio: ${site}) en los últimos 5 minutos.`,
          ip,
          sitioOrigen: site,
          proxyGeoHint,
          usuarioObjetivo: actor,
          endpoint: entry.endpoints.join(', '),
          detalles: { statusCode: status, endpoints: entry.endpoints, count: entry.timestamps.length, sitioOrigen: site },
          dedupeKey: `acceso_no_autorizado|${ip}|${site}`,
        });
      }
    }

    // 4) Detect anomalous sensitive data harvesting / scraping bursts (robo_informacion)
    const isSensitiveGet =
      req.method === 'GET' &&
      status >= 200 &&
      status < 400 &&
      SENSITIVE_DATA_READ_PATTERNS.some((p) => pathLower.includes(p));
    if (isSensitiveGet) {
      const exfilKey = `${ip}|${actor}`;
      const entry = exfiltrationWindows.get(exfilKey) || {
        timestamps: [],
        endpoints: new Set<string>(),
      };
      entry.timestamps = entry.timestamps.filter((t) => now - t < 60 * 1000);
      entry.timestamps.push(now);
      entry.endpoints.add(req.path);
      exfiltrationWindows.set(exfilKey, entry);

      if (entry.timestamps.length >= 30) {
        void createOrEscalateAlert({
          tipo: 'robo_informacion',
          severidad: 'critica',
          titulo: `Posible robo / extracción masiva de información (${entry.timestamps.length} consultas en 1 min)`,
          descripcion: `Se detectó un patrón anómalo de descarga/consulta masiva (${entry.timestamps.length} peticiones en 60s) sobre módulos sensibles desde la IP ${ip} (${site}) por "${actor}".`,
          ip,
          sitioOrigen: site,
          proxyGeoHint,
          usuarioObjetivo: actor,
          endpoint: Array.from(entry.endpoints).slice(0, 6).join(', '),
          detalles: { count: entry.timestamps.length, endpoints: Array.from(entry.endpoints), sitioOrigen: site },
          dedupeKey: `robo_scraping|${exfilKey}`,
        });
      }
    }

    // 5) Monitor rapid bulk DELETE operations
    if (req.method === 'DELETE' && status >= 200 && status < 300) {
      const delActor = req.auth?.login || req.auth?.sub || 'Desconocido';
      const delKey = `${ip}|${delActor}`;
      const entry = bulkDeleteWindows.get(delKey) || { timestamps: [], actor: delActor };
      entry.timestamps = entry.timestamps.filter((t) => now - t < 2 * 60 * 1000);
      entry.timestamps.push(now);
      bulkDeleteWindows.set(delKey, entry);

      const threshold = Math.max(4, currentConfig.bulkDeleteThreshold || 8);
      if (entry.timestamps.length >= threshold) {
        void createOrEscalateAlert({
          tipo: 'eliminacion_masiva',
          severidad: 'alta',
          titulo: `Eliminaciones masivas detectadas (${entry.timestamps.length} en 2 min)`,
          descripcion: `El usuario "${delActor}" realizó ${entry.timestamps.length} eliminaciones consecutivas en menos de 2 minutos desde la IP ${ip}.`,
          ip,
          sitioOrigen: site,
          proxyGeoHint,
          usuarioObjetivo: delActor,
          endpoint: req.path,
          detalles: { count: entry.timestamps.length, sitioOrigen: site },
          dedupeKey: `eliminacion_masiva|${delKey}`,
        });
      }
    }
  });

  next();
}

// --- Superusuario & Soporte Management Actions ---

export async function getSentinelOverview() {
  const config = await getConfig();
  await hydrateBlockedIpsFromDb();

  let alerts: SecurityAlertRecord[] = inMemoryAlerts.filter(
    (a) => a.tipo !== 'conflicto_sesion'
  );
  if (isDBConnected()) {
    try {
      const dbAlerts: any[] = await withDBTimeout(
        SecurityAlertModel.find({ tipo: { $ne: 'conflicto_sesion' } })
          .sort({ timestamp: -1 })
          .limit(100)
          .lean(),
        2500,
        'sentinel getOverview alerts'
      );
      const mergedMap = new Map<string, SecurityAlertRecord>();
      for (const a of dbAlerts) {
        mergedMap.set(a.id, a as SecurityAlertRecord);
      }
      for (const a of inMemoryAlerts) {
        if (a.tipo !== 'conflicto_sesion' && !mergedMap.has(a.id)) {
          mergedMap.set(a.id, a);
        }
      }
      alerts = Array.from(mergedMap.values())
        .sort((a, b) => b.timestamp - a.timestamp)
        .slice(0, 100);
    } catch {}
  }

  const now = Date.now();
  const blockedIps = Array.from(blockedIpsMap.values()).filter((b) => b.expiraEn > now);
  const activeSessions = sessionHooksRef ? await sessionHooksRef.listSessions() : [];

  return {
    config,
    stats: {
      activeAlerts: alerts.filter((a) => a.estado === 'activa').length,
      criticalActive: alerts.filter((a) => a.estado === 'activa' && a.severidad === 'critica').length,
      resolvedAlerts: alerts.filter((a) => a.estado === 'resuelta').length,
      cancelledAlerts: alerts.filter((a) => a.estado === 'cancelada').length,
      blockedIpsCount: blockedIps.length,
      activeSessionsCount: activeSessions.length,
      dataEncryptionEnabled: isDataEncryptionEnabled(),
      smtpConfigured: Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS),
    },
    alerts,
    blockedIps,
    activeSessions: activeSessions.map((s: any) => ({
      sessionId: s.sessionId,
      userId: s.userId,
      userName: s.userName,
      device: s.device,
      ip: s.ip,
      lastPing: s.lastPing,
      loggedInAt: s.loggedInAt,
    })),
  };
}

export async function updateSentinelConfig(
  updates: Partial<SentinelConfig>,
  actor: string
): Promise<SentinelConfig> {
  const prev = await getConfig();
  const next: SentinelConfig = {
    ...prev,
    enabled: updates.enabled !== undefined ? Boolean(updates.enabled) : prev.enabled,
    autoBlockOnCritical:
      updates.autoBlockOnCritical !== undefined
        ? Boolean(updates.autoBlockOnCritical)
        : prev.autoBlockOnCritical,
    emailAlertsEnabled:
      updates.emailAlertsEnabled !== undefined
        ? Boolean(updates.emailAlertsEnabled)
        : prev.emailAlertsEnabled,
    failedLoginThreshold:
      updates.failedLoginThreshold !== undefined
        ? Math.min(Math.max(Number(updates.failedLoginThreshold) || 10, 5), 50)
        : prev.failedLoginThreshold,
    unauthorizedBurstThreshold:
      updates.unauthorizedBurstThreshold !== undefined
        ? Math.min(Math.max(Number(updates.unauthorizedBurstThreshold) || 10, 5), 50)
        : prev.unauthorizedBurstThreshold,
    bulkDeleteThreshold:
      updates.bulkDeleteThreshold !== undefined
        ? Math.min(Math.max(Number(updates.bulkDeleteThreshold) || 8, 3), 50)
        : prev.bulkDeleteThreshold,
    customAlertEmails: Array.isArray(updates.customAlertEmails)
      ? updates.customAlertEmails
          .map((e) => safeString(e).toLowerCase())
          .filter((e) => e.includes('@') && e.length <= 120)
          .slice(0, 10)
      : prev.customAlertEmails,
    actualizadoPor: safeString(actor) || 'Superusuario / Soporte',
  };

  currentConfig = next;
  configHydratedFromDb = true;

  if (isDBConnected()) {
    try {
      await withDBTimeout(
        SecuritySentinelConfigModel.findOneAndUpdate(
          { id: 'global-sentinel' },
          { $set: next },
          { upsert: true, new: true }
        ),
        2500,
        'sentinel updateConfig'
      );
    } catch {}
  }

  return next;
}

export async function runManualSecurityScan(actor: string) {
  const nowIso = new Date().toISOString();
  const cfg = await getConfig();
  currentConfig = { ...cfg, lastScanAt: nowIso, actualizadoPor: actor };
  if (isDBConnected()) {
    SecuritySentinelConfigModel.findOneAndUpdate(
      { id: 'global-sentinel' },
      { $set: { lastScanAt: nowIso, actualizadoPor: actor } },
      { upsert: true }
    )
      .exec()
      .catch(() => {});
  }

  const findings: string[] = [];
  let warmFailures = 0;
  const now = Date.now();
  for (const [k, entry] of failedLoginWindows.entries()) {
    if (k.startsWith('ip_only|')) {
      const recent = entry.timestamps.filter((t) => now - t < 5 * 60 * 1000);
      if (recent.length >= 5) warmFailures += recent.length;
    }
  }
  if (warmFailures > 0) {
    findings.push(`${warmFailures} intentos fallidos masivos recientes en ventana de vigilancia (5 min).`);
  }

  if (warmFailures >= cfg.failedLoginThreshold) {
    await createOrEscalateAlert({
      tipo: 'escaneo_anomalias',
      severidad: 'alta',
      titulo: 'Amenaza activa detectada durante barrido manual del Vigilante',
      descripcion: findings.join(' '),
      usuarioObjetivo: actor,
      endpoint: '/api/security/sentinel/scan',
      detalles: { findings },
      dedupeKey: `scan|${Math.floor(now / 60000)}`,
    });
  }

  const overview = await getSentinelOverview();
  return {
    scannedAt: nowIso,
    findings,
    clean: findings.length === 0,
    ...overview,
  };
}

export async function triggerSimulatedDrillAlert(actor: string) {
  return createOrEscalateAlert({
    tipo: 'simulacro',
    severidad: 'alta',
    titulo: 'Simulacro de Amenaza — Alarma del Vigilante (Superusuario y Soporte)',
    descripcion: `Alerta de prueba activada por ${actor} para verificar el disparo de notificación por correo, campana oficial de Superusuario y Soporte, ubicación aproximada por IP y botones de contención inmediata.`,
    ip: '198.51.100.77',
    sitioOrigen: 'ataque-externo-simulado.example',
    ubicacionAproximada: 'Ciudad de México, CDMX, México · C.P. aprox. 06600 · Red/ISP: Simulación de Prueba (19.4326, -99.1332)',
    usuarioObjetivo: 'cuenta_prueba_intruso',
    endpoint: '/api/auth/login',
    detalles: {
      simulacro: true,
      ejecutadoPor: actor,
      geo: {
        ciudad: 'Ciudad de México',
        region: 'CDMX',
        pais: 'México',
        codigoPostal: '06600',
        isp: 'Simulación de Prueba',
        latitud: 19.4326,
        longitud: -99.1332,
        esAproximada: true,
      },
    },
    dedupeKey: `simulacro|${Date.now()}`,
    cooldownMs: 0,
    forceEmail: true,
  });
}

export async function remediateSecurityAlert(params: {
  alertId: string;
  action: 'block_ip' | 'kill_session' | 'lock_user' | 'resolve' | 'cancel';
  nota?: string;
  actor: string;
  requesterIp?: string;
}): Promise<{
  ok: boolean;
  message: string;
  error?: string;
  alert?: SecurityAlertRecord;
}> {
  const cleanId = safeString(params.alertId);
  if (!cleanId) return { ok: false, message: '', error: 'ID de alerta requerido.' };

  let alert: SecurityAlertRecord | undefined = inMemoryAlerts.find((a) => a.id === cleanId);
  if (!alert && isDBConnected()) {
    try {
      const dbDoc: any = await withDBTimeout(
        SecurityAlertModel.findOne({ id: cleanId }).lean(),
        2500,
        'sentinel findAlert'
      );
      if (dbDoc) alert = dbDoc as SecurityAlertRecord;
    } catch {}
  }

  if (!alert) {
    return { ok: false, message: '', error: 'Alerta de seguridad no encontrada.' };
  }

  const nowIso = new Date().toISOString();
  const cleanActor = safeString(params.actor) || 'Superusuario / Soporte';
  const cleanNota = safeString(params.nota);
  let actionSummary = alert.accionAplicada || '';
  let nextStatus: SentinelAlertStatus = alert.estado;
  let resultMsg = '';

  if (params.action === 'block_ip') {
    if (!alert.ip) {
      return { ok: false, message: '', error: 'Esta alerta no tiene una IP origen asociada.' };
    }
    if (params.requesterIp && alert.ip === params.requesterIp && alert.tipo !== 'simulacro') {
      return {
        ok: false,
        message: '',
        error: 'No puedes bloquear tu propia IP actual desde este panel para evitar perder acceso.',
      };
    }
    const blockRes = await blockIpAddress({
      ip: alert.ip,
      motivo: cleanNota || `Bloqueada desde alerta: ${alert.titulo}`,
      alertId: alert.id,
      actor: cleanActor,
      durationHours: 24,
    });
    if (!blockRes.ok) {
      return { ok: false, message: '', error: blockRes.error || 'No se pudo bloquear la IP.' };
    }
    actionSummary = `IP ${alert.ip} bloqueada (24h)`;
    nextStatus = 'resuelta';
    resultMsg = `IP ${alert.ip} bloqueada y alerta marcada como resuelta.`;
  } else if (params.action === 'kill_session') {
    let killedCount = 0;
    const revokedIds: string[] = [];

    if (sessionHooksRef) {
      if (alert.usuarioObjetivo) {
        const idsByUser = await sessionHooksRef.deleteSessionsForUser(alert.usuarioObjetivo);
        revokedIds.push(...idsByUser);
      }
      if (alert.ip && alert.tipo !== 'simulacro') {
        const idsByIp = await sessionHooksRef.deleteSessionsForIp(alert.ip);
        revokedIds.push(...idsByIp);
      }
    }

    for (const sid of revokedIds) {
      revokeSessionId(sid);
      killedCount++;
    }

    actionSummary =
      killedCount > 0
        ? `Sesión(es) revocadas (${killedCount})`
        : 'Sin sesiones activas coincidentes; cierre preventivo registrado';
    nextStatus = 'resuelta';
    resultMsg =
      killedCount > 0
        ? `Se cerraron y revocaron ${killedCount} sesión(es) sospechosas.`
        : 'Cierre de sesión preventivo aplicado y alerta resuelta.';
  } else if (params.action === 'lock_user') {
    const target = safeString(alert.usuarioObjetivo);
    if (!target || target === 'Anónimo' || target === 'Sin sesión válida' || target === 'Token manipulado') {
      return { ok: false, message: '', error: 'La alerta no identifica una cuenta de usuario válida.' };
    }

    let lockedUserName = '';
    if (isDBConnected()) {
      try {
        const users: any[] = await withDBTimeout(
          UserModel.find().lean(),
          2500,
          'sentinel lockUser lookup'
        );
        const targetLower = target.toLowerCase();
        const found = users.find((u) => {
          const uId = String(u.id || '').toLowerCase();
          const uLogin = decryptDeepText(String(u.usuarioLogin || '')).trim().toLowerCase();
          const uMail = decryptDeepText(String(u.correo || '')).trim().toLowerCase();
          return uId === targetLower || uLogin === targetLower || uMail === targetLower;
        });

        if (found) {
          const foundRole = String(found.rol || '').toLowerCase();
          if (foundRole === 'superusuario' || foundRole === 'soporte') {
            return {
              ok: false,
              message: '',
              error: 'Por protección institucional no es posible suspender una cuenta Superusuario o Soporte desde aquí.',
            };
          }
          await withDBTimeout(
            UserModel.updateOne({ id: found.id }, { $set: { activo: false } }),
            2000,
            'sentinel lockUser update'
          );
          if (sessionHooksRef) {
            const revoked = await sessionHooksRef.deleteSessionsForUser(found.id);
            revoked.forEach((sid) => revokeSessionId(sid));
          }
          lockedUserName = found.usuarioLogin ? decryptDeepText(found.usuarioLogin) : found.id;
        }
      } catch {}
    }

    if (!lockedUserName && alert.tipo !== 'simulacro') {
      return {
        ok: false,
        message: '',
        error: `No se encontró una cuenta suspendible coincidente con "${target}".`,
      };
    }

    actionSummary = lockedUserName
      ? `Cuenta "${lockedUserName}" suspendida y sesión cerrada`
      : `Simulacro: suspensión aplicada a "${target}"`;
    nextStatus = 'resuelta';
    resultMsg = `${actionSummary}. Alerta resuelta.`;
  } else if (params.action === 'resolve') {
    actionSummary = actionSummary || `Solucionada manualmente por ${cleanActor}`;
    nextStatus = 'resuelta';
    resultMsg = 'Alerta marcada como solucionada.';
  } else if (params.action === 'cancel') {
    actionSummary = 'Cancelada / Falso positivo descartado';
    nextStatus = 'cancelada';
    resultMsg = 'Alerta cancelada y archivada.';
  }

  alert.estado = nextStatus;
  alert.accionAplicada = actionSummary;
  alert.notaResolucion = cleanNota || alert.notaResolucion;
  alert.resueltoPor = cleanActor;
  alert.resueltoEn = nowIso;

  const memIdx = inMemoryAlerts.findIndex((a) => a.id === alert!.id);
  if (memIdx !== -1) {
    inMemoryAlerts[memIdx] = { ...alert };
  } else {
    inMemoryAlerts.unshift({ ...alert });
  }

  if (isDBConnected()) {
    try {
      await withDBTimeout(
        SecurityAlertModel.updateOne(
          { id: alert.id },
          {
            $set: {
              estado: alert.estado,
              accionAplicada: alert.accionAplicada,
              notaResolucion: alert.notaResolucion,
              resueltoPor: alert.resueltoPor,
              resueltoEn: alert.resueltoEn,
            },
          }
        ),
        2000,
        'sentinel updateAlertResolution'
      );
    } catch {}
  }

  return { ok: true, message: resultMsg, alert };
}

export async function revokeActiveSessionDirectly(sessionId: string, userId?: string): Promise<number> {
  let count = 0;
  if (sessionId) {
    revokeSessionId(sessionId);
    count++;
  }
  if (sessionHooksRef && userId) {
    const ids = await sessionHooksRef.deleteSessionsForUser(userId);
    ids.forEach((id) => revokeSessionId(id));
    if (ids.length > count) count = ids.length;
  } else if (isDBConnected() && sessionId) {
    ActiveSessionModel.deleteMany({ sessionId }).exec().catch(() => {});
  }
  return count;
}
