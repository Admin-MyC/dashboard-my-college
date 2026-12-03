import React, { useState, useEffect, useCallback } from 'react';
import {
  Shield,
  ShieldAlert,
  ShieldCheck,
  X,
  Lock,
  KeyRound,
  CheckCircle2,
  AlertTriangle,
  Server,
  Zap,
  RefreshCw,
  Copy,
  Check,
  Download,
  BellRing,
  Ban,
  LogOut,
  UserX,
  XCircle,
  Search,
  Mail,
  Activity,
  Unlock,
  MapPin,
} from 'lucide-react';
import { getAuthHeaders } from '../services/apiClient';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  onSentinelUpdated?: (activeCount: number, overview?: any) => void;
}

interface SecurityAlertItem {
  id: string;
  tipo: string;
  severidad: 'baja' | 'media' | 'alta' | 'critica';
  estado: 'activa' | 'resuelta' | 'cancelada';
  titulo: string;
  descripcion: string;
  ip: string;
  sitioOrigen?: string;
  ubicacionAproximada?: string;
  usuarioObjetivo: string;
  endpoint: string;
  detalles?: Record<string, any>;
  conteoEventos: number;
  emailEnviado: boolean;
  emailDestinatarios: string[];
  emailModo: string;
  accionAplicada: string;
  notaResolucion: string;
  resueltoPor: string;
  resueltoEn: string;
  detectadoEn: string;
}

interface BlockedIpItem {
  ip: string;
  motivo: string;
  bloqueadoPor: string;
  bloqueadoEn: string;
  expiraEn: number;
}

interface ActiveSessionItem {
  sessionId: string;
  userId: string;
  userName: string;
  device: string;
  ip: string;
  lastPing: number;
  loggedInAt: string;
}

const SEVERITY_BADGE: Record<string, string> = {
  critica: 'bg-rose-600 text-white border-rose-700',
  alta: 'bg-orange-100 text-orange-900 border-orange-300',
  media: 'bg-amber-100 text-amber-900 border-amber-300',
  baja: 'bg-slate-100 text-slate-700 border-slate-300',
};

const STATUS_BADGE: Record<string, string> = {
  activa: 'bg-rose-100 text-rose-800 border-rose-300',
  resuelta: 'bg-emerald-100 text-emerald-800 border-emerald-300',
  cancelada: 'bg-slate-100 text-slate-600 border-slate-300',
};

export const SecurityAuditModal: React.FC<Props> = ({
  isOpen,
  onClose,
  onSentinelUpdated,
}) => {
  const [activeTab, setActiveTab] = useState<'sentinel' | 'crypto'>('sentinel');
  const [securityStatus, setSecurityStatus] = useState<any>(null);
  const [isLoadingStatus, setIsLoadingStatus] = useState(false);

  // Sentinel State
  const [sentinelData, setSentinelData] = useState<{
    config: {
      enabled: boolean;
      autoBlockOnCritical: boolean;
      emailAlertsEnabled: boolean;
      failedLoginThreshold: number;
      unauthorizedBurstThreshold: number;
      bulkDeleteThreshold: number;
      customAlertEmails: string[];
      lastScanAt: string;
    };
    stats: {
      activeAlerts: number;
      criticalActive: number;
      resolvedAlerts: number;
      cancelledAlerts: number;
      blockedIpsCount: number;
      activeSessionsCount: number;
      dataEncryptionEnabled: boolean;
      smtpConfigured: boolean;
    };
    alerts: SecurityAlertItem[];
    blockedIps: BlockedIpItem[];
    activeSessions: ActiveSessionItem[];
  } | null>(null);
  const [isLoadingSentinel, setIsLoadingSentinel] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [isTestingAlert, setIsTestingAlert] = useState(false);
  const [isUpdatingConfig, setIsUpdatingConfig] = useState(false);
  const [busyActionKey, setBusyActionKey] = useState<string | null>(null);
  const [alertFilter, setAlertFilter] = useState<'activas' | 'resueltas' | 'canceladas' | 'todas'>('activas');
  const [sentinelFeedback, setSentinelFeedback] = useState<{
    type: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);
  const [extraEmailInput, setExtraEmailInput] = useState('');

  // Interactive Bcrypt Tester
  const [testPassword, setTestPassword] = useState('MyCollege2026!');
  const [generatedHash, setGeneratedHash] = useState('');
  const [isHashing, setIsHashing] = useState(false);
  const [verifyPasswordInput, setVerifyPasswordInput] = useState('MyCollege2026!');
  const [verificationResult, setVerificationResult] = useState<boolean | null>(null);
  const [isVerifying, setIsVerifying] = useState(false);
  const [copied, setCopied] = useState(false);
  const [isDownloadingReport, setIsDownloadingReport] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);

  const fetchSentinelOverview = useCallback(async () => {
    setIsLoadingSentinel(true);
    try {
      const res = await fetch('/api/security/sentinel', {
        headers: getAuthHeaders(),
      });
      if (res.ok) {
        const data = await res.json();
        setSentinelData(data);
        setExtraEmailInput((data?.config?.customAlertEmails || []).join(', '));
        onSentinelUpdated?.(Number(data?.stats?.activeAlerts || 0), data);
      }
    } catch (err) {
      console.error('Error fetching sentinel overview:', err);
    } finally {
      setIsLoadingSentinel(false);
    }
  }, [onSentinelUpdated]);

  const fetchSecurityStatus = useCallback(async () => {
    setIsLoadingStatus(true);
    try {
      const res = await fetch('/api/security/status', {
        headers: getAuthHeaders(),
      });
      if (res.ok) {
        const data = await res.json();
        setSecurityStatus(data.security);
      }
    } catch (err) {
      console.error('Error fetching security status:', err);
    } finally {
      setIsLoadingStatus(false);
    }
  }, []);

  useEffect(() => {
    if (isOpen) {
      setSentinelFeedback(null);
      fetchSentinelOverview();
      fetchSecurityStatus();
    }
  }, [isOpen, fetchSentinelOverview, fetchSecurityStatus]);

  const handleToggleConfig = async (
    patch: Partial<{
      enabled: boolean;
      autoBlockOnCritical: boolean;
      emailAlertsEnabled: boolean;
      customAlertEmails: string[];
    }>
  ) => {
    setIsUpdatingConfig(true);
    setSentinelFeedback(null);
    try {
      const res = await fetch('/api/security/sentinel/config', {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        await fetchSentinelOverview();
        setSentinelFeedback({
          type: 'success',
          text: 'Configuración del Vigilante actualizada en el servidor.',
        });
      } else {
        setSentinelFeedback({
          type: 'error',
          text: data.error || 'No se pudo actualizar la configuración.',
        });
      }
    } catch {
      setSentinelFeedback({ type: 'error', text: 'Error de conexión al guardar configuración.' });
    } finally {
      setIsUpdatingConfig(false);
    }
  };

  const handleSaveExtraEmails = async () => {
    const parsed = extraEmailInput
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s.includes('@'));
    await handleToggleConfig({ customAlertEmails: parsed });
  };

  const handleManualScan = async () => {
    setIsScanning(true);
    setSentinelFeedback(null);
    try {
      const res = await fetch('/api/security/sentinel/scan', {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setSentinelData(data);
        onSentinelUpdated?.(Number(data?.stats?.activeAlerts || 0), data);
        setSentinelFeedback({
          type: data.clean ? 'success' : 'info',
          text: data.clean
            ? 'Escaneo completado: sin anomalías activas detectadas.'
            : `Escaneo completado: ${data.findings.join(' ')}`,
        });
      }
    } catch {
      setSentinelFeedback({ type: 'error', text: 'Error ejecutando el escaneo.' });
    } finally {
      setIsScanning(false);
    }
  };

  const handleTestDrillAlert = async () => {
    setIsTestingAlert(true);
    setSentinelFeedback(null);
    try {
      const res = await fetch('/api/security/sentinel/test-alert', {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setAlertFilter('activas');
        await fetchSentinelOverview();
        setSentinelFeedback({
          type: 'info',
          text: 'Alarma de simulacro disparada: revisa las Notificaciones Oficiales (campana) y los botones de contención debajo.',
        });
      } else {
        setSentinelFeedback({ type: 'error', text: data.error || 'No se pudo disparar la prueba.' });
      }
    } catch {
      setSentinelFeedback({ type: 'error', text: 'Error disparando alerta de prueba.' });
    } finally {
      setIsTestingAlert(false);
    }
  };

  const handleRemediateAlert = async (
    alertId: string,
    action: 'block_ip' | 'kill_session' | 'lock_user' | 'resolve' | 'cancel'
  ) => {
    const key = `${alertId}:${action}`;
    setBusyActionKey(key);
    setSentinelFeedback(null);
    try {
      const res = await fetch(`/api/security/sentinel/alerts/${encodeURIComponent(alertId)}/remediate`, {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        await fetchSentinelOverview();
        setSentinelFeedback({
          type: 'success',
          text: data.message || 'Acción de contención aplicada.',
        });
      } else {
        setSentinelFeedback({
          type: 'error',
          text: data.error || 'No fue posible aplicar la acción.',
        });
      }
    } catch {
      setSentinelFeedback({ type: 'error', text: 'Error de red al aplicar la acción.' });
    } finally {
      setBusyActionKey(null);
    }
  };

  const handleUnblockIp = async (ip: string) => {
    setBusyActionKey(`unblock:${ip}`);
    setSentinelFeedback(null);
    try {
      const res = await fetch(`/api/security/sentinel/blocked-ips/${encodeURIComponent(ip)}`, {
        method: 'DELETE',
        headers: getAuthHeaders(),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        await fetchSentinelOverview();
        setSentinelFeedback({ type: 'success', text: data.message || `IP ${ip} desbloqueada.` });
      } else {
        setSentinelFeedback({ type: 'error', text: data.error || 'No se pudo desbloquear la IP.' });
      }
    } catch {
      setSentinelFeedback({ type: 'error', text: 'Error al desbloquear IP.' });
    } finally {
      setBusyActionKey(null);
    }
  };

  const handleTerminateSession = async (sessionId: string, userId: string) => {
    setBusyActionKey(`kill:${sessionId}`);
    setSentinelFeedback(null);
    try {
      const res = await fetch('/api/security/sentinel/sessions/terminate', {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ sessionId, userId }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        await fetchSentinelOverview();
        setSentinelFeedback({ type: 'success', text: data.message || 'Sesión cerrada.' });
      } else {
        setSentinelFeedback({ type: 'error', text: data.error || 'No se pudo cerrar la sesión.' });
      }
    } catch {
      setSentinelFeedback({ type: 'error', text: 'Error al cerrar sesión.' });
    } finally {
      setBusyActionKey(null);
    }
  };

  const handleGenerateHash = async () => {
    if (!testPassword) return;
    setIsHashing(true);
    setVerificationResult(null);
    try {
      const res = await fetch('/api/auth/hash-password', {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ password: testPassword }),
      });
      const data = await res.json();
      if (data.hash) {
        setGeneratedHash(data.hash);
        setVerifyPasswordInput(testPassword);
      }
    } catch (err) {
      console.error('Error hashing password:', err);
    } finally {
      setIsHashing(false);
    }
  };

  const handleVerifyHash = async () => {
    if (!verifyPasswordInput || !generatedHash) return;
    setIsVerifying(true);
    try {
      const res = await fetch('/api/auth/verify-password', {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ password: verifyPasswordInput, hash: generatedHash }),
      });
      const data = await res.json();
      setVerificationResult(data.match === true);
    } catch (err) {
      console.error('Error verifying hash:', err);
      setVerificationResult(false);
    } finally {
      setIsVerifying(false);
    }
  };

  const handleCopyHash = () => {
    if (generatedHash) {
      navigator.clipboard.writeText(generatedHash);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const handleDownloadSystemReportPdf = async () => {
    setIsDownloadingReport(true);
    setReportError(null);
    try {
      const res = await fetch('/api/security/system-report-pdf', {
        headers: getAuthHeaders(),
      });
      if (!res.ok) {
        throw new Error('No fue posible descargar el reporte PDF.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'Reporte_Check_Sistema_MyCollege.pdf';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err: any) {
      setReportError(err?.message || 'Error al descargar el reporte PDF.');
    } finally {
      setIsDownloadingReport(false);
    }
  };

  if (!isOpen) return null;

  const activeAlertsCount = sentinelData?.stats?.activeAlerts || 0;
  const blockedIpSet = new Set((sentinelData?.blockedIps || []).map((b) => b.ip));
  const filteredAlerts = (sentinelData?.alerts || []).filter((a) => {
    if (alertFilter === 'activas') return a.estado === 'activa';
    if (alertFilter === 'resueltas') return a.estado === 'resuelta';
    if (alertFilter === 'canceladas') return a.estado === 'cancelada';
    return true;
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in">
      <div className="bg-white rounded-3xl shadow-2xl max-w-4xl w-full max-h-[92vh] flex flex-col overflow-hidden border border-slate-200">
        {/* Header */}
        <div className="p-4 sm:p-5 border-b border-slate-200 flex items-center justify-between bg-gradient-to-r from-slate-900 to-blue-950 text-white">
          <div className="flex items-center gap-3">
            <span
              className={`p-2 sm:p-2.5 rounded-2xl border ${
                activeAlertsCount > 0
                  ? 'bg-rose-500/20 border-rose-400/50'
                  : 'bg-white/10 border-white/20'
              }`}
            >
              {activeAlertsCount > 0 ? (
                <ShieldAlert className="w-5 h-5 text-rose-400 animate-pulse" />
              ) : (
                <Shield className="w-5 h-5 text-amber-400" />
              )}
            </span>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="font-display font-bold text-base sm:text-lg">
                  Auditoría de Seguridad y Vigilante 24/7
                </h3>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                    sentinelData?.config?.enabled !== false
                      ? 'bg-emerald-500/20 text-emerald-300 border-emerald-400/30'
                      : 'bg-slate-600/40 text-slate-300 border-slate-500/40'
                  }`}
                >
                  {sentinelData?.config?.enabled !== false ? 'Vigilante Activo' : 'Vigilante Pausado'}
                </span>
                {activeAlertsCount > 0 && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-rose-500 text-white border border-rose-400 animate-pulse">
                    {activeAlertsCount} alerta{activeAlertsCount === 1 ? '' : 's'} activa
                    {activeAlertsCount === 1 ? '' : 's'}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-300">
                Monitoreo de intrusiones · Alertas por correo y campana oficial · Contención inmediata
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-slate-400 hover:text-white p-1.5 rounded-xl hover:bg-white/10 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Sub-Navigation Tabs */}
        <div className="px-4 sm:px-6 pt-3 bg-slate-50 border-b border-slate-200 flex items-center gap-2 overflow-x-auto">
          <button
            type="button"
            onClick={() => setActiveTab('sentinel')}
            className={`px-4 py-2 text-xs font-bold rounded-t-xl border-b-2 flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === 'sentinel'
                ? 'border-blue-900 text-blue-950 bg-white'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <BellRing className={`w-3.5 h-3.5 ${activeAlertsCount > 0 ? 'text-rose-600' : 'text-blue-700'}`} />
            <span>Vigilante y Alarma 24/7</span>
            {activeAlertsCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-rose-600 text-white text-[10px] font-black">
                {activeAlertsCount}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('crypto')}
            className={`px-4 py-2 text-xs font-bold rounded-t-xl border-b-2 flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === 'crypto'
                ? 'border-blue-900 text-blue-950 bg-white'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <Lock className="w-3.5 h-3.5 text-amber-600" />
            <span>Criptografía, Políticas y Reporte</span>
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5">
          {activeTab === 'sentinel' ? (
            <>
              {/* Control Center & Summary */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3.5 rounded-2xl bg-rose-50/70 border border-rose-200">
                  <div className="text-[11px] font-semibold text-rose-700">Alertas Activas</div>
                  <div className="text-2xl font-black text-rose-900 mt-0.5">
                    {sentinelData?.stats?.activeAlerts ?? 0}
                  </div>
                  <div className="text-[10px] text-rose-600">
                    {sentinelData?.stats?.criticalActive ?? 0} críticas
                  </div>
                </div>
                <div className="p-3.5 rounded-2xl bg-amber-50/70 border border-amber-200">
                  <div className="text-[11px] font-semibold text-amber-800">IPs Bloqueadas</div>
                  <div className="text-2xl font-black text-amber-950 mt-0.5">
                    {sentinelData?.stats?.blockedIpsCount ?? 0}
                  </div>
                  <div className="text-[10px] text-amber-700">Bloqueo activo en API</div>
                </div>
                <div className="p-3.5 rounded-2xl bg-blue-50/70 border border-blue-200">
                  <div className="text-[11px] font-semibold text-blue-800">Sesiones Activas</div>
                  <div className="text-2xl font-black text-blue-950 mt-0.5">
                    {sentinelData?.stats?.activeSessionsCount ?? 0}
                  </div>
                  <div className="text-[10px] text-blue-700">Monitoreadas en vivo</div>
                </div>
                <div className="p-3.5 rounded-2xl bg-emerald-50/70 border border-emerald-200">
                  <div className="text-[11px] font-semibold text-emerald-800">Resueltas / Cerradas</div>
                  <div className="text-2xl font-black text-emerald-950 mt-0.5">
                    {(sentinelData?.stats?.resolvedAlerts ?? 0) +
                      (sentinelData?.stats?.cancelledAlerts ?? 0)}
                  </div>
                  <div className="text-[10px] text-emerald-700">Historial auditado</div>
                </div>
              </div>

              {/* Vigilante Controls & Toggles */}
              <div className="p-4 rounded-2xl bg-slate-900 text-slate-100 border border-slate-800 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800 pb-3">
                  <div className="flex items-center gap-2.5">
                    <ShieldCheck
                      className={`w-5 h-5 ${
                        sentinelData?.config?.enabled !== false ? 'text-emerald-400' : 'text-slate-500'
                      }`}
                    />
                    <div>
                      <div className="text-xs font-bold text-white">
                        Vigilante Automático de Seguridad (Superusuario y Soporte)
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Detecta únicamente amenazas reales: intentos de hackeo, ataques masivos desde la misma IP o sitio, robo de información e inyección a la base de datos. Accesos y altas se registran solo en Bitácora.
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleManualScan}
                      disabled={isScanning}
                      className="px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                    >
                      <Search className={`w-3.5 h-3.5 ${isScanning ? 'animate-spin' : ''}`} />
                      <span>{isScanning ? 'Escaneando...' : 'Escanear Ahora'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleTestDrillAlert}
                      disabled={isTestingAlert}
                      className="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                    >
                      <BellRing className={`w-3.5 h-3.5 ${isTestingAlert ? 'animate-bounce' : ''}`} />
                      <span>{isTestingAlert ? 'Disparando...' : 'Probar Alarma'}</span>
                    </button>
                  </div>
                </div>

                {/* Config Switches */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                  <label className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-800/80 border border-slate-700 cursor-pointer">
                    <span className="font-semibold text-slate-200">Vigilancia 24/7 Activa</span>
                    <input
                      type="checkbox"
                      checked={sentinelData?.config?.enabled !== false}
                      disabled={isUpdatingConfig}
                      onChange={(e) => handleToggleConfig({ enabled: e.target.checked })}
                      className="w-4 h-4 accent-emerald-500 cursor-pointer"
                    />
                  </label>
                  <label className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-800/80 border border-slate-700 cursor-pointer">
                    <span className="font-semibold text-slate-200">Notificar por Correo + Campana</span>
                    <input
                      type="checkbox"
                      checked={sentinelData?.config?.emailAlertsEnabled !== false}
                      disabled={isUpdatingConfig}
                      onChange={(e) => handleToggleConfig({ emailAlertsEnabled: e.target.checked })}
                      className="w-4 h-4 accent-amber-400 cursor-pointer"
                    />
                  </label>
                  <label className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-800/80 border border-slate-700 cursor-pointer">
                    <span className="font-semibold text-slate-200">Auto-bloquear IP Crítica</span>
                    <input
                      type="checkbox"
                      checked={Boolean(sentinelData?.config?.autoBlockOnCritical)}
                      disabled={isUpdatingConfig}
                      onChange={(e) => handleToggleConfig({ autoBlockOnCritical: e.target.checked })}
                      className="w-4 h-4 accent-rose-500 cursor-pointer"
                    />
                  </label>
                </div>

                {/* Custom alert recipients */}
                <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-center text-xs">
                  <div className="flex items-center gap-1.5 text-slate-300 shrink-0">
                    <Mail className="w-3.5 h-3.5 text-amber-400" />
                    <span>Correos extra de alerta:</span>
                  </div>
                  <input
                    type="text"
                    value={extraEmailInput}
                    onChange={(e) => setExtraEmailInput(e.target.value)}
                    placeholder="seguridad@colegio.edu.mx, monitoreo@dominio.com (opcional)"
                    className="flex-1 px-3 py-1.5 rounded-xl bg-slate-800 border border-slate-700 text-white placeholder:text-slate-500 text-xs focus:outline-none focus:ring-1 focus:ring-amber-400"
                  />
                  <button
                    type="button"
                    onClick={handleSaveExtraEmails}
                    disabled={isUpdatingConfig}
                    className="px-3 py-1.5 rounded-xl bg-slate-700 hover:bg-slate-600 text-white font-bold text-xs cursor-pointer"
                  >
                    Guardar Correos
                  </button>
                </div>
              </div>

              {/* Action Feedback Banner */}
              {sentinelFeedback && (
                <div
                  className={`p-3 rounded-2xl border text-xs font-semibold flex items-center gap-2 animate-in fade-in ${
                    sentinelFeedback.type === 'success'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : sentinelFeedback.type === 'error'
                      ? 'bg-rose-50 border-rose-200 text-rose-900'
                      : 'bg-blue-50 border-blue-200 text-blue-900'
                  }`}
                >
                  {sentinelFeedback.type === 'error' ? (
                    <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                  ) : (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  )}
                  <span>{sentinelFeedback.text}</span>
                </div>
              )}

              {/* Alert Filters & Refresh */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 flex-wrap">
                  {(
                    [
                      ['activas', 'Activas'],
                      ['resueltas', 'Solucionadas'],
                      ['canceladas', 'Canceladas'],
                      ['todas', 'Todas'],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setAlertFilter(val)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors cursor-pointer ${
                        alertFilter === val
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={fetchSentinelOverview}
                  className="text-xs font-semibold text-blue-700 hover:text-blue-900 flex items-center gap-1 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isLoadingSentinel ? 'animate-spin' : ''}`} />
                  <span>Actualizar alertas</span>
                </button>
              </div>

              {/* Alerts List */}
              <div className="space-y-3">
                {filteredAlerts.length === 0 ? (
                  <div className="p-8 rounded-2xl border border-dashed border-slate-300 bg-slate-50 text-center space-y-2">
                    <ShieldCheck className="w-8 h-8 text-emerald-600 mx-auto" />
                    <div className="text-sm font-bold text-slate-800">
                      {alertFilter === 'activas'
                        ? 'Sin alertas sospechosas activas'
                        : 'No hay alertas en esta categoría'}
                    </div>
                    <p className="text-xs text-slate-500 max-w-md mx-auto">
                      El Vigilante monitorea en tiempo real ataques masivos desde la misma IP/sitio, intentos de hackeo, robo de información e inyecciones a la base de datos, alertando a <strong>Superusuario y Soporte</strong>. Puedes usar <strong>Probar Alarma</strong> para verificar el flujo completo.
                    </p>
                  </div>
                ) : (
                  filteredAlerts.map((alert) => (
                    <div
                      key={alert.id}
                      className={`p-4 rounded-2xl border space-y-3 ${
                        alert.estado === 'activa'
                          ? 'bg-white border-rose-200 shadow-xs'
                          : 'bg-slate-50/70 border-slate-200'
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="space-y-1 min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase border ${
                                SEVERITY_BADGE[alert.severidad] || SEVERITY_BADGE.media
                              }`}
                            >
                              {alert.severidad}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border ${
                                STATUS_BADGE[alert.estado] || STATUS_BADGE.activa
                              }`}
                            >
                              {alert.estado === 'resuelta' ? 'Solucionada' : alert.estado}
                            </span>
                            {alert.conteoEventos > 1 && (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-900 text-white">
                                ×{alert.conteoEventos} eventos
                              </span>
                            )}
                            <span className="text-[11px] font-mono text-slate-400">
                              {new Date(alert.detectadoEn).toLocaleString('es-MX')}
                            </span>
                          </div>
                          <h4 className="font-bold text-sm text-slate-900">{alert.titulo}</h4>
                          <p className="text-xs text-slate-600 leading-relaxed">{alert.descripcion}</p>
                        </div>
                      </div>

                      {/* Telemetry Metadata */}
                      <div className="flex flex-wrap gap-2 text-[11px] text-slate-600">
                        {alert.ip && (
                          <span className="px-2 py-1 rounded-lg bg-slate-100 border border-slate-200 font-mono">
                            IP: <strong>{alert.ip}</strong>
                          </span>
                        )}
                        {(alert.ubicacionAproximada || alert.detalles?.geo?.summary) && (
                          <span className="px-2 py-1 rounded-lg bg-amber-50 border border-amber-200 text-amber-950 inline-flex items-center gap-1">
                            <MapPin className="w-3 h-3 text-amber-700 shrink-0" />
                            <span>
                              Ubicación aprox.:{' '}
                              <strong>
                                {alert.ubicacionAproximada || alert.detalles?.geo?.summary}
                              </strong>
                            </span>
                            {Number.isFinite(Number(alert.detalles?.geo?.latitud)) &&
                              Number.isFinite(Number(alert.detalles?.geo?.longitud)) && (
                                <a
                                  href={`https://www.google.com/maps?q=${Number(
                                    alert.detalles?.geo?.latitud
                                  )},${Number(alert.detalles?.geo?.longitud)}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="ml-1 underline font-bold text-blue-700 hover:text-blue-900"
                                >
                                  Ver mapa
                                </a>
                              )}
                          </span>
                        )}
                        {(alert.sitioOrigen || alert.detalles?.sitioOrigen) && (
                          <span className="px-2 py-1 rounded-lg bg-slate-100 border border-slate-200 font-mono">
                            Sitio: <strong>{alert.sitioOrigen || alert.detalles?.sitioOrigen}</strong>
                          </span>
                        )}
                        {alert.usuarioObjetivo && (
                          <span className="px-2 py-1 rounded-lg bg-slate-100 border border-slate-200">
                            Objetivo: <strong>{alert.usuarioObjetivo}</strong>
                          </span>
                        )}
                        {alert.endpoint && (
                          <span className="px-2 py-1 rounded-lg bg-slate-100 border border-slate-200 font-mono">
                            Ruta: {alert.endpoint}
                          </span>
                        )}
                        <span className="px-2 py-1 rounded-lg bg-blue-50 border border-blue-200 text-blue-800">
                          {alert.emailModo === 'smtp' && alert.emailEnviado
                            ? 'Correo SMTP + Bandeja Oficial (Superusuario y Soporte) enviados'
                            : alert.emailModo === 'smtp_auth_fallback'
                            ? 'Bandeja Oficial Superusuario/Soporte notificada (SMTP requiere Contraseña de Aplicación)'
                            : 'Notificado en Bandeja Oficial Superusuario y Soporte'}
                        </span>
                      </div>

                      {/* Resolution Info OR Containment Actions */}
                      {alert.estado === 'activa' ? (
                        <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center gap-2">
                          {alert.ip && !blockedIpSet.has(alert.ip) && (
                            <button
                              type="button"
                              onClick={() => handleRemediateAlert(alert.id, 'block_ip')}
                              disabled={busyActionKey !== null}
                              className="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                            >
                              <Ban className="w-3.5 h-3.5" />
                              <span>Bloquear IP</span>
                            </button>
                          )}
                          {(alert.usuarioObjetivo || alert.ip) && (
                            <button
                              type="button"
                              onClick={() => handleRemediateAlert(alert.id, 'kill_session')}
                              disabled={busyActionKey !== null}
                              className="px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                            >
                              <LogOut className="w-3.5 h-3.5" />
                              <span>Cerrar Sesión(es)</span>
                            </button>
                          )}
                          {alert.usuarioObjetivo &&
                            alert.usuarioObjetivo !== 'Anónimo' &&
                            alert.usuarioObjetivo !== 'Sin sesión válida' && (
                              <button
                                type="button"
                                onClick={() => handleRemediateAlert(alert.id, 'lock_user')}
                                disabled={busyActionKey !== null}
                                className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-900 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                              >
                                <UserX className="w-3.5 h-3.5" />
                                <span>Suspender Cuenta</span>
                              </button>
                            )}
                          <button
                            type="button"
                            onClick={() => handleRemediateAlert(alert.id, 'resolve')}
                            disabled={busyActionKey !== null}
                            className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Marcar Solucionada</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemediateAlert(alert.id, 'cancel')}
                            disabled={busyActionKey !== null}
                            className="px-3 py-1.5 rounded-xl bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            <span>Cancelar / Falso Positivo</span>
                          </button>
                        </div>
                      ) : (
                        <div className="pt-2 border-t border-slate-200/70 text-[11px] text-slate-600 flex flex-wrap items-center justify-between gap-2">
                          <span>
                            <strong>Acción:</strong> {alert.accionAplicada || 'Cerrada'}
                          </span>
                          <span>
                            Por <strong>{alert.resueltoPor || 'Superusuario / Soporte'}</strong> ·{' '}
                            {alert.resueltoEn
                              ? new Date(alert.resueltoEn).toLocaleString('es-MX')
                              : ''}
                          </span>
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>

              {/* Blocked IPs Panel */}
              {(sentinelData?.blockedIps?.length || 0) > 0 && (
                <div className="p-4 rounded-2xl bg-rose-50/50 border border-rose-200 space-y-2.5">
                  <div className="text-xs font-bold text-rose-900 flex items-center gap-1.5">
                    <Ban className="w-4 h-4 text-rose-600" />
                    <span>Direcciones IP Bloqueadas ({sentinelData?.blockedIps.length})</span>
                  </div>
                  <div className="space-y-2">
                    {sentinelData?.blockedIps.map((b) => (
                      <div
                        key={b.ip}
                        className="p-2.5 rounded-xl bg-white border border-rose-200 flex flex-wrap items-center justify-between gap-2 text-xs"
                      >
                        <div>
                          <span className="font-mono font-bold text-slate-900">{b.ip}</span>
                          <span className="text-slate-500 ml-2">{b.motivo}</span>
                          <div className="text-[10px] text-slate-400">
                            Bloqueado por {b.bloqueadoPor} · Expira:{' '}
                            {new Date(b.expiraEn).toLocaleString('es-MX')}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleUnblockIp(b.ip)}
                          disabled={busyActionKey !== null}
                          className="px-3 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-white font-bold text-[11px] flex items-center gap-1 cursor-pointer"
                        >
                          <Unlock className="w-3 h-3" />
                          <span>Desbloquear IP</span>
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Active Sessions Monitor */}
              {(sentinelData?.activeSessions?.length || 0) > 0 && (
                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-2.5">
                  <div className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                    <Activity className="w-4 h-4 text-blue-600" />
                    <span>Sesiones Activas Detectadas ({sentinelData?.activeSessions.length})</span>
                  </div>
                  <div className="space-y-2 max-h-44 overflow-y-auto">
                    {sentinelData?.activeSessions.map((s) => (
                      <div
                        key={s.sessionId}
                        className="p-2.5 rounded-xl bg-white border border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-bold text-slate-900 truncate">
                            {s.userName || s.userId}{' '}
                            <span className="font-mono font-normal text-slate-500">
                              ({s.ip || 'IP oculta'})
                            </span>
                          </div>
                          <div className="text-[10px] text-slate-400 truncate">{s.device}</div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleTerminateSession(s.sessionId, s.userId)}
                          disabled={busyActionKey !== null}
                          className="px-2.5 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-bold text-[11px] flex items-center gap-1 cursor-pointer"
                        >
                          <LogOut className="w-3 h-3" />
                          <span>Cerrar Sesión</span>
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          ) : (
            <>
              {/* 3 Pillars Overview Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {/* Card 1: Bcrypt */}
                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
                  <div className="flex items-center justify-between">
                    <div className="p-2 rounded-xl bg-amber-100 text-amber-800">
                      <KeyRound className="w-4 h-4" />
                    </div>
                    <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                      10 Rondas
                    </span>
                  </div>
                  <h4 className="font-bold text-slate-900 text-xs sm:text-sm">Hashing Bcrypt</h4>
                  <p className="text-[11px] text-slate-500 leading-snug">
                    Salting aleatorio y derivación criptográfica lenta anti-GPU.
                  </p>
                </div>

                {/* Card 2: Rate Limit */}
                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
                  <div className="flex items-center justify-between">
                    <div className="p-2 rounded-xl bg-blue-100 text-blue-800">
                      <Zap className="w-4 h-4" />
                    </div>
                    <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                      Activo
                    </span>
                  </div>
                  <h4 className="font-bold text-slate-900 text-xs sm:text-sm">Rate Limiting</h4>
                  <p className="text-[11px] text-slate-500 leading-snug">
                    Protección automática contra ataques de fuerza bruta y abuso de API.
                  </p>
                </div>

                {/* Card 3: Helmet */}
                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
                  <div className="flex items-center justify-between">
                    <div className="p-2 rounded-xl bg-purple-100 text-purple-800">
                      <Server className="w-4 h-4" />
                    </div>
                    <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                      Helmet 8.x
                    </span>
                  </div>
                  <h4 className="font-bold text-slate-900 text-xs sm:text-sm">Cabeceras Helmet</h4>
                  <p className="text-[11px] text-slate-500 leading-snug">
                    Protección HSTS, nosniff, anti-XSS y ocultación de Express.
                  </p>
                </div>
              </div>

              {/* Interactive Bcrypt Test Console */}
              <div className="bg-slate-900 text-slate-100 rounded-2xl p-4 sm:p-5 border border-slate-800 space-y-4 shadow-inner">
                <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                  <div className="flex items-center gap-2">
                    <Lock className="w-4 h-4 text-amber-400" />
                    <span className="font-mono text-xs font-bold uppercase tracking-wider text-slate-200">
                      Laboratorio Criptográfico Bcrypt en Vivo
                    </span>
                  </div>
                  <span className="text-[10px] font-mono text-slate-400">Backend API: /api/auth/*</span>
                </div>

                {/* Hash Generator */}
                <div className="space-y-2">
                  <label className="text-xs font-semibold text-slate-300">
                    1. Contraseña en texto plano para encriptar:
                  </label>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      value={testPassword}
                      onChange={(e) => setTestPassword(e.target.value)}
                      className="flex-1 px-3 py-2 text-xs font-mono bg-slate-800 border border-slate-700 rounded-xl text-white focus:outline-none focus:ring-1 focus:ring-amber-400"
                      placeholder="Escribe una contraseña de prueba..."
                    />
                    <button
                      type="button"
                      onClick={handleGenerateHash}
                      disabled={isHashing}
                      className="px-4 py-2 bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-600 hover:to-amber-700 text-slate-950 font-bold text-xs rounded-xl shadow-xs transition-all cursor-pointer flex items-center justify-center gap-1.5"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isHashing ? 'animate-spin' : ''}`} />
                      <span>{isHashing ? 'Generando...' : 'Generar Hash Bcrypt'}</span>
                    </button>
                  </div>
                </div>

                {/* Generated Hash Display */}
                {generatedHash && (
                  <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 space-y-2">
                    <div className="flex items-center justify-between text-[11px] text-slate-400">
                      <span className="font-mono">Hash Bcrypt Resultante ($2a$10$...):</span>
                      <button
                        onClick={handleCopyHash}
                        className="flex items-center gap-1 text-amber-400 hover:text-amber-300 cursor-pointer"
                      >
                        {copied ? (
                          <Check className="w-3.5 h-3.5 text-emerald-400" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        <span>{copied ? 'Copiado' : 'Copiar'}</span>
                      </button>
                    </div>
                    <div className="font-mono text-xs text-amber-300 break-all select-all bg-slate-900/80 p-2.5 rounded-lg border border-slate-800">
                      {generatedHash}
                    </div>
                  </div>
                )}

                {/* Hash Verifier */}
                {generatedHash && (
                  <div className="space-y-2 pt-2 border-t border-slate-800">
                    <label className="text-xs font-semibold text-slate-300">
                      2. Verificar contraseña contra el hash anterior (Bcrypt Compare):
                    </label>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        type="text"
                        value={verifyPasswordInput}
                        onChange={(e) => {
                          setVerifyPasswordInput(e.target.value);
                          setVerificationResult(null);
                        }}
                        className="flex-1 px-3 py-2 text-xs font-mono bg-slate-800 border border-slate-700 rounded-xl text-white focus:outline-none focus:ring-1 focus:ring-amber-400"
                      />
                      <button
                        type="button"
                        onClick={handleVerifyHash}
                        disabled={isVerifying}
                        className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs rounded-xl shadow-xs transition-all cursor-pointer flex items-center justify-center gap-1.5"
                      >
                        <CheckCircle2 className={`w-3.5 h-3.5 ${isVerifying ? 'animate-spin' : ''}`} />
                        <span>{isVerifying ? 'Verificando...' : 'Verificar Coincidencia'}</span>
                      </button>
                    </div>

                    {verificationResult !== null && (
                      <div
                        className={`p-3 rounded-xl border flex items-center gap-2.5 text-xs font-semibold ${
                          verificationResult
                            ? 'bg-emerald-950/60 border-emerald-500/40 text-emerald-300'
                            : 'bg-rose-950/60 border-rose-500/40 text-rose-300'
                        }`}
                      >
                        {verificationResult ? (
                          <>
                            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                            <span>
                              ¡Coincidencia exitosa! bcrypt.compare() validó la contraseña en tiempo constante.
                            </span>
                          </>
                        ) : (
                          <>
                            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                            <span>Contraseña inválida. El hash no corresponde con el texto ingresado.</span>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Detailed Status List */}
              <div className="space-y-3">
                <h4 className="font-bold text-slate-900 text-xs sm:text-sm flex items-center justify-between">
                  <span>Auditoría de Políticas de Seguridad del Servidor</span>
                  <button
                    onClick={fetchSecurityStatus}
                    className="text-[11px] font-semibold text-blue-700 hover:text-blue-900 flex items-center gap-1 cursor-pointer"
                  >
                    <RefreshCw className={`w-3 h-3 ${isLoadingStatus ? 'animate-spin' : ''}`} />
                    <span>Actualizar estado</span>
                  </button>
                </h4>

                <div className="space-y-2 text-xs">
                  <div className="p-3 bg-white rounded-xl border border-slate-200 flex items-start gap-3">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                    <div className="space-y-0.5 flex-1">
                      <div className="font-bold text-slate-800">
                        Cifrado en MongoDB AES-256-GCM + Índices Ciegos HMAC-SHA256
                      </div>
                      <p className="text-slate-500 text-[11px]">
                        Estado:{' '}
                        <strong>
                          {securityStatus?.dataEncryption?.status === 'ACTIVE' ? 'Activo' : 'Pendiente de clave'}
                        </strong>{' '}
                        · Protege credenciales y datos personales de alumnos, tutores y docentes.
                      </p>
                      {((securityStatus?.dataEncryption?.undecryptableUsersCount || 0) > 0 ||
                        (securityStatus?.dataEncryption?.undecryptableStudentsCount || 0) > 0) && (
                        <div className="mt-1.5 p-2 rounded-lg bg-amber-50 border border-amber-300 text-amber-900 text-[11px] font-semibold">
                          Aviso: Se detectaron{' '}
                          {securityStatus.dataEncryption.undecryptableUsersCount || 0} usuario(s) y{' '}
                          {securityStatus.dataEncryption.undecryptableStudentsCount || 0} alumno(s) cifrados con una clave DATA_ENCRYPTION_KEY distinta. Asegúrate de usar exactamente la misma DATA_ENCRYPTION_KEY en todos los despliegues (AI Studio, Vercel y Render).
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="p-3 bg-white rounded-xl border border-slate-200 flex items-start gap-3">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                    <div className="space-y-0.5">
                      <div className="font-bold text-slate-800">
                        Cabeceras HTTP Helmet y Sanitización Anti-Inyección NoSQL
                      </div>
                      <p className="text-slate-500 text-[11px]">
                        Neutraliza operadores <code className="text-blue-700">$</code> y contaminación de prototipos, y reporta intentos directamente al Vigilante.
                      </p>
                    </div>
                  </div>
                  <div className="p-3 bg-white rounded-xl border border-slate-200 flex items-start gap-3">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                    <div className="space-y-0.5">
                      <div className="font-bold text-slate-800">
                        Monitoreo de Sesión Única en Tiempo Real y Firma Persistente
                      </div>
                      <p className="text-slate-500 text-[11px]">
                        Superusuario y Soporte pueden revocar cualquier sesión sospechosa en tiempo real desde la pestaña Vigilante. Persistencia de firma entre reinicios:{' '}
                        <strong>
                          {securityStatus?.sessionSigning?.persistentAcrossRestarts ? 'Activa' : 'Temporal'}
                        </strong>.
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="p-4 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
          <div className="flex flex-col gap-0.5">
            <span className="font-mono text-[11px]">
              Normativa: ISO/IEC 27001 · OWASP Top 10 Compliance
            </span>
            {reportError && (
              <span className="text-[11px] font-semibold text-rose-600">{reportError}</span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleDownloadSystemReportPdf}
              disabled={isDownloadingReport}
              className="px-4 py-2 font-bold text-white bg-[#0B2545] hover:bg-[#133B6E] rounded-xl transition-colors cursor-pointer inline-flex items-center gap-1.5 shadow-xs disabled:opacity-60"
            >
              <Download className="w-3.5 h-3.5 text-amber-300" />
              <span>
                {isDownloadingReport ? 'Descargando PDF...' : 'Descargar Check del Sistema (.PDF)'}
              </span>
            </button>
            <button
              onClick={onClose}
              className="px-4 py-2 font-bold text-slate-700 bg-white border border-slate-300 rounded-xl hover:bg-slate-100 transition-colors cursor-pointer"
            >
              Cerrar Auditoría
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
