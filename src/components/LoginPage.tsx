import React, { useState } from 'react';
import { useApp } from '../context/AppContext';
import { MyCollegeLogo } from './MyCollegeLogo';
import {
  Lock,
  User as UserIcon,
  Mail,
  ArrowRight,
  Shield,
  Eye,
  EyeOff,
  AlertCircle,
  Smartphone,
  RefreshCw,
  KeyRound,
  CheckCircle2,
  X,
} from 'lucide-react';
import {
  attemptUserSessionLogin,
  getDeviceDescription,
  getOrCreateSessionId,
} from '../services/sessionService';
import { apiClient } from '../services/apiClient';

interface LoginPageProps {
  onLoginSuccess?: (user?: any) => void;
  onOpenPublicPreenrollment?: () => void;
  onOpenTutorRegistration?: () => void;
}

export const LoginPage: React.FC<LoginPageProps> = ({
  onLoginSuccess,
}) => {
  const {
    setCurrentUser,
    setSelectedCollegeId,
    refreshAuthenticatedBootstrap,
  } = useApp();

  React.useEffect(() => {
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
      try {
        const termReason = sessionStorage.getItem('my_college_session_terminated_reason');
        if (termReason) {
          setSessionNotice(termReason);
          sessionStorage.removeItem('my_college_session_terminated_reason');
        }
      } catch {
        // ignore
      }
    }
  }, []);

  const [usernameInput, setUsernameInput] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);
  const [activeSessionDevice, setActiveSessionDevice] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  // Password Reset via Email Modal state
  const [isRecoveryOpen, setIsRecoveryOpen] = useState(false);
  const [recoveryEmail, setRecoveryEmail] = useState('');
  const [recoveryStatus, setRecoveryStatus] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const executeLogin = async (foundUser: any, token: string, override = false) => {
    setIsLoading(true);
    setErrorMsg(null);
    setActiveSessionDevice(null);

    try {
      apiClient.setAuthToken(token);
      const sessionResult = await attemptUserSessionLogin(foundUser, override);

      if (!sessionResult.success) {
        apiClient.setAuthToken(null);
        setErrorMsg('Usuario con sesíon activa en otro dispositivo');
        if (sessionResult.activeSessionInfo?.device) {
          setActiveSessionDevice(sessionResult.activeSessionInfo.device);
        }
        setIsLoading(false);
        return;
      }

      const isSuperAccount = foundUser.rol === 'superusuario';

      const cleanLoggedInUser = isSuperAccount
        ? {
            ...foundUser,
            rol: 'superusuario' as const,
            cargo:
              foundUser.cargo && !foundUser.cargo.includes('Soporte') && !foundUser.cargo.includes('Modo Superusuario')
                ? foundUser.cargo
                : 'Superadministrador Maestro de Plataforma',
            colegioId: null,
          }
        : foundUser;

      setCurrentUser(cleanLoggedInUser);
      if (cleanLoggedInUser.rol === 'superusuario' || cleanLoggedInUser.rol === 'soporte') {
        setSelectedCollegeId(null);
      } else if (cleanLoggedInUser.colegioId) {
        setSelectedCollegeId(cleanLoggedInUser.colegioId);
      }

      await refreshAuthenticatedBootstrap(
        cleanLoggedInUser.rol === 'superusuario' || cleanLoggedInUser.rol === 'soporte'
          ? null
          : cleanLoggedInUser.colegioId
      );

      setIsLoading(false);
      if (onLoginSuccess) onLoginSuccess(cleanLoggedInUser);
    } catch {
      apiClient.setAuthToken(null);
      setErrorMsg('Error al verificar sesión activa. Intenta de nuevo.');
      setIsLoading(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setActiveSessionDevice(null);

    const cleanInput = usernameInput.trim();
    const rawPass = password;
    if (!cleanInput || !rawPass) {
      setErrorMsg('Por favor ingresa tu usuario y contraseña.');
      return;
    }

    // Strict validation: Email is NOT allowed for logging in on any profile
    if (cleanInput.includes('@')) {
      setErrorMsg(
        'El acceso al sistema es únicamente mediante tu Usuario asignado (ej. amorales4821). El correo electrónico solo sirve para recibir notificaciones y restablecer tu contraseña.'
      );
      return;
    }

    setIsLoading(true);

    try {
      const clientDevice = getDeviceDescription();
      const clientSessionId = getOrCreateSessionId();
      const dbResult = await apiClient.login(cleanInput, rawPass, false, clientDevice, clientSessionId);

      if (dbResult.success && dbResult.user && dbResult.token) {
        await executeLogin(dbResult.user, dbResult.token, false);
        return;
      }

      if (
        dbResult.code === 'ACTIVE_SESSION_CONFLICT' ||
        dbResult.error?.includes('otro dispositivo')
      ) {
        setErrorMsg('Usuario con sesíon activa en otro dispositivo');
        if (dbResult.activeSession?.device) {
          setActiveSessionDevice(dbResult.activeSession.device);
        }
        setIsLoading(false);
        return;
      }

      setErrorMsg(
        dbResult.error || 'Credenciales inválidas. Verifica tu usuario asignado y contraseña.'
      );
      setIsLoading(false);
    } catch {
      setErrorMsg('No se pudo conectar con el servidor de autenticación. Intenta de nuevo.');
      setIsLoading(false);
    }
  };

  const handleForceLogin = async () => {
    setIsLoading(true);
    const cleanInput = usernameInput.trim();
    const rawPass = password;
    const clientDevice = getDeviceDescription();
    const clientSessionId = getOrCreateSessionId();

    try {
      const dbResult = await apiClient.login(cleanInput, rawPass, true, clientDevice, clientSessionId);
      if (dbResult.success && dbResult.user && dbResult.token) {
        await executeLogin(dbResult.user, dbResult.token, true);
        return;
      }
      setErrorMsg(dbResult.error || 'Credenciales inválidas.');
    } catch {
      setErrorMsg('No se pudo conectar con el servidor de autenticación.');
    } finally {
      setIsLoading(false);
    }
  };

  const handlePasswordRecovery = async (e: React.FormEvent) => {
    e.preventDefault();
    setRecoveryStatus(null);
    const cleanMail = recoveryEmail.trim().toLowerCase();
    if (!cleanMail || !cleanMail.includes('@')) {
      setRecoveryStatus({
        type: 'error',
        message: 'Por favor ingresa un correo electrónico válido registrado en tu cuenta.',
      });
      return;
    }

    const res = await apiClient.recoverPassword(cleanMail);
    if (!res.success) {
      setRecoveryStatus({
        type: 'error',
        message: res.error || 'No se pudo procesar la solicitud de restablecimiento.',
      });
      return;
    }

    setRecoveryStatus({
      type: 'success',
      message:
        res.message ||
        `Si el correo ${recoveryEmail.trim()} está registrado, recibirás las instrucciones de restablecimiento y tu Usuario de acceso.`,
    });
  };

  return (
    <div className="min-h-screen bg-white flex flex-col justify-between p-3 sm:p-6 lg:p-8 relative selection:bg-amber-100 selection:text-amber-900">
      {/* Subtle Ambient Glows on White Canvas */}
      <div className="absolute top-1/4 left-1/4 w-72 sm:w-96 h-72 sm:h-96 bg-blue-100/60 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute bottom-1/4 right-1/4 w-72 sm:w-96 h-72 sm:h-96 bg-amber-100/50 rounded-full blur-3xl pointer-events-none" />

      {/* Top Header / Bar */}
      <div className="w-full max-w-6xl mx-auto flex items-center justify-between z-10 py-2 sm:py-3 border-b border-slate-200 mb-3 sm:mb-6">
        <div className="flex items-center gap-2 sm:gap-3">
          <MyCollegeLogo size="sm" />
        </div>
        <span className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1 rounded-full text-[11px] sm:text-xs font-semibold bg-amber-50 text-amber-900 border border-amber-300 shadow-2xs">
          <Shield className="w-3.5 h-3.5 text-amber-600 shrink-0" />
          <span>Portal Oficial</span>
        </span>
      </div>

      {/* Main Login Container - Fully adaptive to mobile & desktop */}
      <div className="w-full max-w-6xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-12 items-center relative z-10 flex-1 my-auto py-2 sm:py-4">
        {/* Left Column: Platform Branding on White */}
        <div className="lg:col-span-6 space-y-4 sm:space-y-6 text-center flex flex-col items-center justify-center">
          <div className="flex justify-center items-center w-full">
            <MyCollegeLogo size="login" className="drop-shadow-sm max-w-[200px] sm:max-w-none" />
          </div>
          <h1 className="font-display font-black text-2xl sm:text-4xl lg:text-5xl text-[#0B2545] tracking-tight leading-tight max-w-xl text-center px-2">
            Plataforma Integral de Gestión Escolar
          </h1>
          <p className="text-sm sm:text-base lg:text-lg text-slate-600 leading-relaxed max-w-lg mx-auto text-center font-medium px-2">
            Bienvenido al portal institucional multi-plantel de My College.
          </p>
        </div>

        {/* Right Column: Formulario Color Azul */}
        <div className="lg:col-span-6 w-full max-w-md mx-auto">
          <div className="bg-[#0B2545] rounded-2xl sm:rounded-3xl shadow-2xl shadow-blue-950/25 p-5 sm:p-8 border border-blue-800 text-white relative overflow-hidden">
            {/* Subtle inner lighting */}
            <div className="absolute -top-24 -right-24 w-48 h-48 bg-amber-400/10 rounded-full blur-2xl pointer-events-none" />

            <div className="mb-5 sm:mb-6 relative z-10">
              <h2 className="font-display font-extrabold text-xl sm:text-2xl text-white">
                Iniciar Sesión
              </h2>
              <p className="text-xs sm:text-sm text-slate-300 mt-1">
                Ingresa únicamente con tu <strong>Usuario asignado</strong> y contraseña
              </p>
            </div>

            {/* Remote Session Logout Notice Banner */}
            {sessionNotice && (
              <div className="mb-4 p-3.5 rounded-xl bg-amber-500/25 border border-amber-400/60 text-amber-100 text-xs font-semibold flex items-start gap-2.5 animate-in fade-in relative z-10 shadow-lg">
                <AlertCircle className="w-4 h-4 shrink-0 text-amber-300 mt-0.5" />
                <div className="flex-1">
                  <p className="font-bold text-amber-200 text-xs">Sesión Cerrada</p>
                  <p className="text-[11px] text-amber-100/95 mt-0.5 font-normal">{sessionNotice}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setSessionNotice(null)}
                  className="p-1 text-amber-300 hover:text-white cursor-pointer transition-colors"
                  aria-label="Cerrar aviso"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Error Message with requested wording */}
            {errorMsg && (
              <div className="mb-4 p-3.5 rounded-xl bg-rose-500/20 border border-rose-400/40 text-rose-100 text-xs font-semibold space-y-2.5 animate-in fade-in relative z-10 shadow-lg">
                <div className="flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 text-rose-300" />
                  <span className="font-bold text-rose-100">{errorMsg}</span>
                </div>

                {activeSessionDevice && (
                  <div className="flex items-center gap-1.5 text-[11px] text-rose-200/90 pl-6 font-mono">
                    <Smartphone className="w-3.5 h-3.5 text-rose-300 shrink-0" />
                    <span>Dispositivo activo: {activeSessionDevice}</span>
                  </div>
                )}

                {errorMsg.includes('sesíon activa') && (
                  <div className="pt-2 border-t border-rose-400/30 pl-1">
                    <p className="text-[11px] text-rose-200/90 mb-2 leading-tight">
                      Tu cuenta está en uso en otro dispositivo. ¿Deseas desconectarlo e ingresar en este equipo?
                    </p>
                    <button
                      type="button"
                      onClick={handleForceLogin}
                      disabled={isLoading}
                      className="w-full py-2.5 px-3 rounded-xl bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 text-slate-950 font-extrabold text-xs shadow-md transition-all active:scale-98 flex items-center justify-center gap-2 cursor-pointer disabled:opacity-70"
                    >
                      <RefreshCw className="w-3.5 h-3.5 animate-spin-reverse" />
                      <span>Cerrar sesión en el otro dispositivo e ingresar aquí</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            <form onSubmit={handleLogin} className="space-y-4 relative z-10">
              <div>
                <label className="text-xs font-bold text-slate-200 uppercase tracking-wider block mb-1.5">
                  Usuario de Acceso
                </label>
                <div className="relative">
                  <UserIcon className="w-4 h-4 text-slate-300 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    required
                    value={usernameInput}
                    onChange={(e) => setUsernameInput(e.target.value)}
                    placeholder="Ej. amorales4821"
                    autoComplete="username"
                    autoCapitalize="none"
                    className="w-full pl-10 pr-4 py-3 text-xs sm:text-sm bg-white/10 border border-white/20 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#DFB743] focus:bg-white/15 text-white placeholder-slate-400 transition-all font-mono font-medium"
                  />
                </div>
                <p className="text-[10px] text-slate-300/80 mt-1">
                  El acceso es exclusivamente con tu usuario creado (no correo electrónico).
                </p>
              </div>

              <div>
                <label className="text-xs font-bold text-slate-200 uppercase tracking-wider block mb-1.5">
                  Contraseña
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-300 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    autoComplete="current-password"
                    className="w-full pl-10 pr-11 py-3 text-xs sm:text-sm bg-white/10 border border-white/20 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#DFB743] focus:bg-white/15 text-white placeholder-slate-400 transition-all font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-300 hover:text-white p-1 cursor-pointer transition-colors"
                    aria-label={showPassword ? 'Ocultar contraseña' : 'Ver contraseña'}
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                <div className="flex justify-end mt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setRecoveryStatus(null);
                      setIsRecoveryOpen(true);
                    }}
                    className="text-[11px] text-amber-300 hover:text-amber-200 font-semibold hover:underline cursor-pointer"
                  >
                    ¿Olvidaste tu contraseña?
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={isLoading}
                className="w-full mt-2 py-3.5 px-4 rounded-xl bg-gradient-to-r from-[#DFB743] via-[#C59B27] to-[#B68C1C] hover:from-[#E8C252] hover:to-[#A37B14] text-[#0B2545] font-extrabold text-sm shadow-md transition-all active:scale-98 flex items-center justify-center gap-2 cursor-pointer disabled:opacity-70"
              >
                {isLoading ? (
                  <span>Validando credenciales...</span>
                ) : (
                  <>
                    <span>Ingresar al Sistema</span>
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>
            </form>
          </div>
        </div>
      </div>

      {/* Password Recovery Modal (by Email) */}
      {isRecoveryOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/70 backdrop-blur-xs animate-in fade-in">
          <div className="bg-white rounded-3xl shadow-2xl max-w-md w-full overflow-hidden border border-slate-200 p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-amber-100 text-amber-900">
                  <KeyRound className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-display font-bold text-base text-slate-900">
                    Restablecer Contraseña
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Envío de credenciales al correo registrado
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsRecoveryOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-xs text-slate-600 leading-relaxed">
              El correo electrónico se utiliza para recibir notificaciones y recuperar tu acceso. Ingresa tu correo registrado y te enviaremos tu <strong>Usuario asignado</strong> junto con una nueva contraseña de 8 caracteres.
            </p>

            {recoveryStatus && (
              <div
                className={`p-3.5 rounded-xl border text-xs font-semibold flex items-start gap-2 ${
                  recoveryStatus.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-rose-50 border-rose-200 text-rose-900'
                }`}
              >
                {recoveryStatus.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                )}
                <span>{recoveryStatus.message}</span>
              </div>
            )}

            <form onSubmit={handlePasswordRecovery} className="space-y-3">
              <div>
                <label className="text-xs font-bold text-slate-700 block mb-1">
                  Correo Electrónico Registrado
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="email"
                    required
                    value={recoveryEmail}
                    onChange={(e) => setRecoveryEmail(e.target.value)}
                    placeholder="ejemplo@correo.com"
                    className="w-full pl-9 pr-3 py-2.5 text-xs border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-amber-500"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsRecoveryOpen(false)}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 rounded-xl hover:bg-slate-100 cursor-pointer"
                >
                  Cerrar
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-bold text-white bg-[#0B2545] hover:bg-[#133E6E] rounded-xl shadow-xs cursor-pointer"
                >
                  Enviar Restablecimiento
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Footer on White */}
      <div className="w-full max-w-6xl mx-auto py-3 text-center text-xs text-slate-500 border-t border-slate-200 z-10 mt-4">
        <span>© 2026 My College — Plataforma Escolar. Todos los derechos reservados.</span>
      </div>
    </div>
  );
};

