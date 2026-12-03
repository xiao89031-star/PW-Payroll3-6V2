import React, { useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { Language } from '../types';
import { translations } from '../i18n/translations';
import {
  Building2,
  AlertTriangle,
  Lock,
  Globe,
  CheckCircle2,
  LogOut,
  Mail,
  KeyRound,
  RefreshCw,
  UserPlus,
} from 'lucide-react';

interface LoginPageProps {
  language: Language;
  onLanguageChange: (lang: Language) => void;
}

type AuthMode = 'signin' | 'activate' | 'reset';

export const LoginPage: React.FC<LoginPageProps> = ({ language, onLanguageChange }) => {
  const {
    user,
    isAuthorized,
    isDisabled,
    isEmailUnverified,
    isAdminChecking,
    signInWithGoogle,
    signInWithEmail,
    registerAdminAccount,
    resendVerificationEmail,
    refreshAuthProfile,
    sendPasswordReset,
    signOut,
    authError,
    clearAuthError,
    bootstrapEmail,
  } = useAuth();
  const t = translations[language];

  const [mode, setMode] = useState<AuthMode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  const switchMode = (nextMode: AuthMode) => {
    setMode(nextMode);
    setLocalError(null);
    setInfoMsg(null);
    clearAuthError();
  };

  const handleEmailFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    setInfoMsg(null);

    const cleanEmail = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setLocalError('Please enter a valid email address.');
      return;
    }

    if (mode === 'reset') {
      setSubmitting(true);
      try {
        await sendPasswordReset(cleanEmail);
        setInfoMsg(`Password reset email sent to ${cleanEmail}. Check your inbox.`);
      } catch (err: any) {
        setLocalError(err?.message || 'Failed to send password reset email.');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (password.length < 8) {
      setLocalError('Password must be at least 8 characters.');
      return;
    }

    if (mode === 'activate' && password !== confirmPassword) {
      setLocalError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'signin') {
        await signInWithEmail(cleanEmail, password);
      } else {
        await registerAdminAccount(cleanEmail, password, fullName);
        setInfoMsg(
          `Verification link sent to ${cleanEmail}. Verify your email inbox, then click "I've Verified — Refresh Status".`
        );
      }
    } catch (err: any) {
      setLocalError(err?.message || 'Authentication failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResendVerification = async () => {
    setLocalError(null);
    setInfoMsg(null);
    setSubmitting(true);
    try {
      await resendVerificationEmail();
      setInfoMsg(`Verification email re-sent to ${user?.email}. Please check your inbox and spam folder.`);
    } catch (err: any) {
      setLocalError(err?.message || 'Could not resend verification email.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRefreshVerification = async () => {
    setLocalError(null);
    setInfoMsg(null);
    setSubmitting(true);
    try {
      await refreshAuthProfile();
    } catch (err: any) {
      setLocalError(err?.message || 'Could not refresh account status.');
    } finally {
      setSubmitting(false);
    }
  };

  const displayError = localError || authError;

  return (
    <div className="min-h-screen bg-slate-950 flex flex-col justify-between text-slate-100">
      {/* Top Bar with Language Toggle */}
      <div className="p-4 flex justify-between items-center max-w-7xl mx-auto w-full">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-lg bg-blue-600 flex items-center justify-center font-bold text-white shadow-sm">
            <Building2 className="w-5 h-5" />
          </div>
          <span className="font-bold text-base tracking-tight text-white">{t.appTitle}</span>
        </div>
        <button
          onClick={() => onLanguageChange(language === 'en' ? 'zh' : 'en')}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-slate-900 border border-slate-800 hover:bg-slate-800 text-xs text-slate-300 transition"
        >
          <Globe className="w-3.5 h-3.5 text-blue-400" />
          <span>{language === 'en' ? '中文' : 'English'}</span>
        </button>
      </div>

      {/* Main Login Card */}
      <div className="flex-1 flex items-center justify-center px-4 py-8">
        <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl p-8 backdrop-blur-sm">
          {/* Logo & Headline */}
          <div className="text-center mb-6">
            <div className="w-16 h-16 rounded-2xl bg-gradient-to-tr from-blue-700 to-indigo-600 flex items-center justify-center mx-auto mb-4 text-white shadow-lg shadow-blue-500/20">
              <Lock className="w-8 h-8" />
            </div>
            <h1 className="text-2xl font-bold text-white tracking-tight">
              {t.loginTitle}
            </h1>
            <p className="text-sm text-slate-400 mt-2 leading-relaxed">
              {language === 'zh'
                ? '仅限授权 HR 管理员使用。支持邮箱密码或 Google 账号安全验证登录。'
                : 'Secure portal for authorized HR administrators. Sign in with Email/Password or Google.'}
            </p>
          </div>

          {/* State 1: Email Verification Required */}
          {user && isEmailUnverified && !isAdminChecking && (
            <div className="mb-6 bg-blue-950/50 border border-blue-700/60 rounded-xl p-4 text-left space-y-3">
              <div className="flex items-start gap-3">
                <Mail className="w-5 h-5 text-blue-400 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-blue-100">
                    {language === 'zh' ? '请先验证您的邮箱地址' : 'Verify Your Email Address'}
                  </h3>
                  <p className="text-xs text-blue-200/80 mt-1">
                    {language === 'zh'
                      ? '请点击发送至您邮箱的验证链接，完成后点击刷新状态按钮进入系统。'
                      : 'We sent a verification link to your email. Click the link in your inbox, then refresh your status below.'}
                  </p>
                  <div className="mt-2 bg-slate-950/60 border border-blue-800/50 rounded-lg px-2.5 py-1.5 font-mono text-xs text-blue-200 truncate">
                    {user.email}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleRefreshVerification}
                  disabled={submitting}
                  data-testid="refresh-verification-btn"
                  className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold transition disabled:opacity-50"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>{language === 'zh' ? '我已验证，刷新状态' : "I've Verified — Refresh Status"}</span>
                </button>
                <button
                  type="button"
                  onClick={handleResendVerification}
                  disabled={submitting}
                  className="w-full py-2 px-3 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold transition disabled:opacity-50"
                >
                  {language === 'zh' ? '重新发送验证邮件' : 'Resend Verification Email'}
                </button>
                <button
                  type="button"
                  onClick={signInWithGoogle}
                  disabled={submitting || isAdminChecking}
                  className="w-full py-2 px-3 rounded-lg bg-white hover:bg-slate-100 text-slate-900 text-xs font-semibold transition disabled:opacity-50"
                >
                  {language === 'zh' ? '改用 Google 账号直接登录（免邮件验证）' : 'Sign in with Google Instead'}
                </button>
                <button
                  type="button"
                  onClick={signOut}
                  className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-lg bg-red-950/60 hover:bg-red-900/60 border border-red-800/60 text-red-200 text-xs font-semibold transition"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>{t.signOut}</span>
                </button>
              </div>
            </div>
          )}

          {/* State 2: Verified user but UNAUTHORIZED or DISABLED */}
          {user && !isEmailUnverified && !isAuthorized && !isAdminChecking && (
            <div className="mb-6 bg-red-950/60 border border-red-700/60 rounded-xl p-4 text-left">
              <div className="flex items-start gap-3">
                <AlertTriangle className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-red-200">
                    {isDisabled
                      ? (language === 'zh' ? '访问受限：管理员账号已被禁用' : 'Access Restricted: Admin Account Disabled')
                      : t.unauthorizedTitle}
                  </h3>
                  <p className="text-xs text-red-300/90 mt-1">
                    {isDisabled
                      ? (language === 'zh'
                          ? '您的管理员权限已被超级管理员禁用，无法访问薪资数据。'
                          : 'Your administrator access has been disabled by a Super Admin. You can no longer access CMS data.')
                      : t.unauthorizedMessage}
                  </p>
                  <div className="mt-3 bg-red-900/30 border border-red-800/40 rounded-lg p-2.5 flex items-center gap-2 text-xs text-red-200">
                    <Mail className="w-4 h-4 text-red-400 shrink-0" />
                    <span className="font-mono truncate">{user.email}</span>
                  </div>
                  <p className="text-xs text-slate-400 mt-2">
                    {t.contactAdmin}
                  </p>

                  <div className="mt-4">
                    <button
                      onClick={signOut}
                      className="w-full flex items-center justify-center gap-2 py-2 px-4 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-semibold shadow transition"
                    >
                      <LogOut className="w-4 h-4" />
                      {t.switchToAuthorized}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Status / Error Banners */}
          {infoMsg && (
            <div className="mb-4 bg-emerald-950/60 border border-emerald-700/60 rounded-xl p-3 text-xs text-emerald-200 flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              <span>{infoMsg}</span>
            </div>
          )}

          {displayError && (
            <div className="mb-4 bg-amber-950/60 border border-amber-700/60 rounded-xl p-3 text-xs text-amber-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <span>{displayError}</span>
            </div>
          )}

          {/* Authentication Controls (hidden while verification-pending view is active) */}
          {(!user || (!isEmailUnverified && !isAuthorized && !isAdminChecking)) && (
            <div className="space-y-4">
              {/* Mode Tabs: Sign In | Activate Account */}
              <div className="grid grid-cols-2 gap-1 bg-slate-950 p-1 rounded-xl border border-slate-800">
                <button
                  type="button"
                  onClick={() => switchMode('signin')}
                  data-testid="auth-mode-signin"
                  className={`py-2 px-3 rounded-lg text-xs font-semibold transition ${
                    mode === 'signin' || mode === 'reset'
                      ? 'bg-blue-600 text-white shadow'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {language === 'zh' ? '邮箱登录' : 'Email Sign In'}
                </button>
                <button
                  type="button"
                  onClick={() => switchMode('activate')}
                  data-testid="auth-mode-activate"
                  className={`py-2 px-3 rounded-lg text-xs font-semibold transition flex items-center justify-center gap-1.5 ${
                    mode === 'activate'
                      ? 'bg-blue-600 text-white shadow'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  <span>{language === 'zh' ? '激活新管理员' : 'Activate Account'}</span>
                </button>
              </div>

              <form onSubmit={handleEmailFormSubmit} className="space-y-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                    {language === 'zh' ? '已授权管理员邮箱' : 'Authorized Admin Email'}
                  </label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="admin@company.com"
                    data-testid="login-email-input"
                    className="w-full px-3 py-2 text-xs rounded-xl bg-slate-950 border border-slate-700 text-white placeholder-slate-500 font-mono focus:outline-none focus:border-blue-500"
                  />
                </div>

                {mode === 'activate' && (
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                      {language === 'zh' ? '姓名 (可选)' : 'Full Name (Optional)'}
                    </label>
                    <input
                      type="text"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="HR Officer"
                      data-testid="register-name-input"
                      className="w-full px-3 py-2 text-xs rounded-xl bg-slate-950 border border-slate-700 text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                    />
                  </div>
                )}

                {mode !== 'reset' && (
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-[11px] font-semibold text-slate-300">
                        {language === 'zh' ? '密码' : 'Password'}
                      </label>
                      {mode === 'signin' && (
                        <button
                          type="button"
                          onClick={() => switchMode('reset')}
                          className="text-[11px] text-blue-400 hover:text-blue-300"
                        >
                          {language === 'zh' ? '忘记密码？' : 'Forgot password?'}
                        </button>
                      )}
                    </div>
                    <input
                      type="password"
                      required
                      minLength={8}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="••••••••"
                      data-testid="login-password-input"
                      className="w-full px-3 py-2 text-xs rounded-xl bg-slate-950 border border-slate-700 text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                    />
                  </div>
                )}

                {mode === 'activate' && (
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                      {language === 'zh' ? '确认密码' : 'Confirm Password'}
                    </label>
                    <input
                      type="password"
                      required
                      minLength={8}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="••••••••"
                      data-testid="register-confirm-password-input"
                      className="w-full px-3 py-2 text-xs rounded-xl bg-slate-950 border border-slate-700 text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                    />
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting || isAdminChecking}
                  data-testid="email-auth-submit-btn"
                  className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold text-xs shadow-md transition disabled:opacity-50"
                >
                  <KeyRound className="w-4 h-4" />
                  <span>
                    {submitting
                      ? 'Processing...'
                      : mode === 'signin'
                      ? (language === 'zh' ? '使用邮箱密码登录' : 'Sign In with Email')
                      : mode === 'activate'
                      ? (language === 'zh' ? '创建并激活管理员账号' : 'Create Authorized Admin Account')
                      : (language === 'zh' ? '发送重置密码邮件' : 'Send Password Reset Email')}
                  </span>
                </button>

                {mode === 'reset' && (
                  <button
                    type="button"
                    onClick={() => switchMode('signin')}
                    className="w-full text-center text-[11px] text-slate-400 hover:text-white"
                  >
                    {language === 'zh' ? '返回登录' : 'Back to Sign In'}
                  </button>
                )}
              </form>

              <div className="relative flex py-1 items-center">
                <div className="flex-grow border-t border-slate-800" />
                <span className="shrink mx-3 text-[11px] text-slate-500 uppercase">or</span>
                <div className="flex-grow border-t border-slate-800" />
              </div>

              {/* Google Sign-In */}
              <button
                type="button"
                onClick={signInWithGoogle}
                disabled={isAdminChecking || submitting}
                className="w-full flex items-center justify-center gap-3 py-2.5 px-4 rounded-xl bg-white hover:bg-slate-100 text-slate-900 font-semibold text-xs shadow-md transition transform active:scale-[0.99] disabled:opacity-50"
              >
                <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24">
                  <path
                    fill="#4285F4"
                    d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
                  />
                </svg>
                <span>{t.loginButton}</span>
              </button>

              <div className="text-center pt-1">
                <p className="text-[11px] text-slate-500">
                  Allowlisted Superadmin: <span className="font-mono text-slate-400">{bootstrapEmail}</span>
                </p>
              </div>
            </div>
          )}

          {/* Verification in Progress State */}
          {user && isAdminChecking && (
            <div className="py-6 text-center space-y-3">
              <div className="w-8 h-8 border-2 border-blue-500 border-t-transparent rounded-full animate-spin mx-auto" />
              <p className="text-xs text-slate-400">Verifying HR admin permissions against allowlist...</p>
            </div>
          )}

          {/* Security Features Checklist */}
          <div className="mt-6 pt-5 border-t border-slate-800 space-y-2 text-xs text-slate-400">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>Verified Email &amp; Admin Allowlist Enforcement</span>
            </div>
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>Firebase Zero-Trust Attribute-Based Access Control</span>
            </div>
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>Shared Firestore Payroll Storage &amp; Audit Tracking</span>
            </div>
          </div>
        </div>
      </div>

      {/* Footer */}
      <div className="p-4 text-center text-xs text-slate-600 border-t border-slate-900">
        HR Salary CMS V1.0 • Enterprise Security • Firebase Firestore Database
      </div>
    </div>
  );
};
