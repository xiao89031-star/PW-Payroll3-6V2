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
  Eye,
  EyeOff,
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
    signInWithEmail,
    registerAdminAccount,
    resendVerificationEmail,
    refreshAuthProfile,
    sendPasswordReset,
    signOut,
    authError,
    clearAuthError,
  } = useAuth();
  const t = translations[language];

  const [mode, setMode] = useState<AuthMode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [showPassword, setShowPassword] = useState(false);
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
      setLocalError(language === 'zh' ? '请输入有效的邮箱地址。' : 'Please enter a valid email address.');
      return;
    }

    if (mode === 'reset') {
      setSubmitting(true);
      try {
        await sendPasswordReset(cleanEmail);
        setInfoMsg(
          language === 'zh'
            ? `密码重置邮件已发送至 ${cleanEmail}，请查收邮箱（含垃圾邮件箱）。`
            : `Password reset email sent to ${cleanEmail}. Check your inbox and spam folder.`
        );
      } catch (err: any) {
        setLocalError(err?.message || 'Failed to send password reset email.');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (password.length < 8) {
      setLocalError(language === 'zh' ? '密码长度至少为 8 位。' : 'Password must be at least 8 characters.');
      return;
    }

    if (mode === 'activate' && password !== confirmPassword) {
      setLocalError(language === 'zh' ? '两次输入的密码不一致。' : 'Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'signin') {
        await signInWithEmail(cleanEmail, password);
      } else {
        await registerAdminAccount(cleanEmail, password, fullName);
        setInfoMsg(
          language === 'zh'
            ? `验证链接已发送至 ${cleanEmail}。请先打开邮箱点击验证链接，再点击「我已验证邮件，刷新状态」。`
            : `Verification link sent to ${cleanEmail}. Verify your email inbox, then click "I've Verified — Refresh Status".`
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
      setInfoMsg(
        language === 'zh'
          ? `验证邮件已重新发送至 ${user?.email}，请查收收件箱及垃圾邮件箱。`
          : `Verification email re-sent to ${user?.email}. Please check your inbox and spam folder.`
      );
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
                ? '仅限授权 HR 管理员使用。可直接使用超级管理员分配的邮箱与密码登录。'
                : 'Secure portal for authorized HR administrators. Sign in directly with your assigned email and password.'}
            </p>
          </div>

          {/* State 1: Email Verification Required */}
          {user && isEmailUnverified && !isAdminChecking && (
            <div className="mb-6 bg-blue-950/50 border border-blue-700/60 rounded-xl p-4 text-left space-y-3">
              <div className="flex items-start gap-3">
                <Mail className="w-5 h-5 text-blue-400 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-blue-100">
                    {language === 'zh' ? '请先完成邮箱验证' : 'Verify Your Email Address'}
                  </h3>
                  <p className="text-xs text-blue-200/85 mt-1 leading-relaxed">
                    {language === 'zh'
                      ? '您的邮箱密码已登录成功，但该邮箱尚未完成验证（数据库安全规则要求邮箱处于已验证状态才可读取数据）。请点击下方「重新发送验证邮件」，打开收件箱或垃圾邮件箱点击验证链接后，再点击「我已验证邮件，刷新状态」。'
                      : 'Your email & password signed in, but this email address is not verified yet (required by Firestore security rules). Click "Resend Verification Email" below, open the link in your inbox or spam folder, then click "I\'ve Verified — Refresh Status".'}
                  </p>
                  <div className="mt-2 bg-slate-950/60 border border-blue-800/50 rounded-lg px-2.5 py-1.5 font-mono text-xs text-blue-200 truncate">
                    {user.email}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleResendVerification}
                  disabled={submitting}
                  className="w-full py-2.5 px-3 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold transition disabled:opacity-50"
                >
                  {language === 'zh' ? '重新发送验证邮件' : 'Resend Verification Email'}
                </button>
                <button
                  type="button"
                  onClick={handleRefreshVerification}
                  disabled={submitting}
                  data-testid="refresh-verification-btn"
                  className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition disabled:opacity-50"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>{language === 'zh' ? '我已验证邮件，刷新状态' : "I've Verified — Refresh Status"}</span>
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

          {/* Email + Password Form */}
          {(!user || (!isEmailUnverified && !isAuthorized && !isAdminChecking)) && (
            <div className="space-y-4">
              {mode !== 'signin' && (
                <div className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 flex items-center justify-between text-xs">
                  <span className="font-semibold text-blue-300">
                    {mode === 'activate'
                      ? (language === 'zh' ? '首次设置密码激活（仅限白名单邮箱）' : 'First-Time Password Setup (Allowlisted Only)')
                      : (language === 'zh' ? '通过邮箱重置登录密码' : 'Reset Assigned Password')}
                  </span>
                  <button
                    type="button"
                    onClick={() => switchMode('signin')}
                    className="text-slate-400 hover:text-white underline"
                  >
                    {language === 'zh' ? '返回登录' : 'Back'}
                  </button>
                </div>
              )}

              <form onSubmit={handleEmailFormSubmit} className="space-y-3.5">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                    {language === 'zh' ? '管理员邮箱' : 'Admin Email'}
                  </label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="admin@company.com"
                    data-testid="login-email-input"
                    className="w-full px-3 py-2.5 text-xs rounded-xl bg-slate-950 border border-slate-700 text-white placeholder-slate-500 font-mono focus:outline-none focus:border-blue-500"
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
                      className="w-full px-3 py-2.5 text-xs rounded-xl bg-slate-950 border border-slate-700 text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                    />
                  </div>
                )}

                {mode !== 'reset' && (
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-[11px] font-semibold text-slate-300">
                        {language === 'zh' ? '登录密码' : 'Password'}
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
                    <div className="relative">
                      <input
                        type={showPassword ? 'text' : 'password'}
                        required
                        minLength={8}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="••••••••"
                        data-testid="login-password-input"
                        className="w-full px-3 py-2.5 pr-9 text-xs rounded-xl bg-slate-950 border border-slate-700 text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200"
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                )}

                {mode === 'activate' && (
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                      {language === 'zh' ? '确认密码' : 'Confirm Password'}
                    </label>
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={8}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="••••••••"
                      data-testid="register-confirm-password-input"
                      className="w-full px-3 py-2.5 text-xs rounded-xl bg-slate-950 border border-slate-700 text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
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
                      ? (language === 'zh' ? '处理中...' : 'Processing...')
                      : mode === 'signin'
                      ? (language === 'zh' ? '使用邮箱密码登录' : 'Sign In with Email & Password')
                      : mode === 'activate'
                      ? (language === 'zh' ? '设置密码并发送验证邮件' : 'Set Password & Send Verification')
                      : (language === 'zh' ? '发送重置密码邮件' : 'Send Password Reset Email')}
                  </span>
                </button>
              </form>

              <div className="text-center pt-1 space-y-1.5">
                <p className="text-[11px] text-slate-500">
                  {language === 'zh'
                    ? '由超级管理员创建的账号可直接凭邮箱与密码登录，无需邮箱验证'
                    : 'Admin accounts created by Super Admin sign in directly with email & password.'}
                </p>
                {mode === 'signin' && (
                  <button
                    type="button"
                    onClick={() => switchMode('activate')}
                    data-testid="auth-mode-activate"
                    className="text-[11px] text-slate-400 hover:text-blue-400 transition underline"
                  >
                    {language === 'zh'
                      ? '已被加入白名单但尚未分配密码？首次激活设置密码'
                      : 'Already allowlisted without a password? Set initial password'}
                  </button>
                )}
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
