import React from 'react';
import { useAuth } from '../context/AuthContext';
import { Language } from '../types';
import { translations } from '../i18n/translations';
import { formatRoleDisplayName } from '../utils/rbac';
import {
  Building2,
  Globe,
  LogOut,
  ShieldCheck,
  UserCheck,
  BookOpen,
  Send,
} from 'lucide-react';

interface NavbarProps {
  language: Language;
  onLanguageChange: (lang: Language) => void;
  onOpenAdmins: () => void;
  onOpenHelp: () => void;
  onOpenTelegram: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  language,
  onLanguageChange,
  onOpenAdmins,
  onOpenHelp,
  onOpenTelegram,
}) => {
  const { user, signOut, isSuperAdmin, adminRole, rolesMap } = useAuth();
  const t = translations[language];

  const isSuperadmin = isSuperAdmin;

  return (
    <header className="bg-slate-900 border-b border-slate-800 text-white sticky top-0 z-40 shadow-md">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
        {/* Brand / Logo */}
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg bg-blue-600 flex items-center justify-center text-white shadow-sm font-bold">
            <Building2 className="w-6 h-6" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="font-bold text-lg tracking-tight text-white">
                {t.appTitle}
              </span>
              <span className="bg-blue-900/60 text-blue-300 text-xs px-2 py-0.5 rounded border border-blue-700/50 font-medium">
                USD
              </span>
              <span className="bg-slate-800 text-slate-300 text-xs px-2 py-0.5 rounded border border-slate-700 font-mono">
                v1.0
              </span>
            </div>
            <p className="text-xs text-slate-400 hidden sm:block">
              {t.appSubtitle}
            </p>
          </div>
        </div>

        {/* Right Tools: Language, Help, Admin (Super Admin only), Profile, SignOut */}
        <div className="flex items-center gap-3">
          {/* Help Manual Button */}
          <button
            onClick={onOpenHelp}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium text-slate-300 hover:text-white hover:bg-slate-800 transition"
            title={t.tabHelp}
          >
            <BookOpen className="w-4 h-4 text-blue-400" />
            <span className="hidden md:inline">{t.tabHelp}</span>
          </button>

          {/* Telegram Bot Settings Button - Super Admin Only */}
          {isSuperadmin && (
            <button
              onClick={onOpenTelegram}
              data-testid="nav-telegram-settings"
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium text-slate-300 hover:text-white hover:bg-slate-800 transition"
              title={t.telegramBot}
            >
              <Send className="w-4 h-4 text-sky-400" />
              <span className="hidden md:inline">{t.telegramBot}</span>
            </button>
          )}

          {/* Admin Allowlist Button - Super Admin Only */}
          {isSuperadmin && (
            <button
              onClick={onOpenAdmins}
              data-testid="nav-admin-allowlist"
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium text-slate-300 hover:text-white hover:bg-slate-800 transition"
              title={t.adminsTitle}
            >
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
              <span className="hidden md:inline">{t.tabAdmins}</span>
            </button>
          )}

          {/* Language Switcher */}
          <button
            onClick={() => onLanguageChange(language === 'en' ? 'zh' : 'en')}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200 border border-slate-700 transition"
            title="Toggle Language / 切换语言"
          >
            <Globe className="w-3.5 h-3.5 text-blue-400" />
            <span>{language === 'en' ? '中文' : 'English'}</span>
          </button>

          {/* User Profile Badge */}
          {user && (
            <div className="flex items-center gap-2 pl-2 border-l border-slate-800">
              {user.photoURL ? (
                <img
                  src={user.photoURL}
                  alt={user.displayName || 'HR Admin'}
                  className="w-8 h-8 rounded-full border border-slate-700"
                />
              ) : (
                <div className="w-8 h-8 rounded-full bg-blue-700 flex items-center justify-center text-xs font-bold">
                  {user.displayName ? user.displayName.charAt(0) : 'HR'}
                </div>
              )}
              <div className="hidden lg:block text-left text-xs">
                <div className="font-semibold text-slate-200 truncate max-w-[130px]">
                  {user.displayName || user.email}
                </div>
                <div className="text-[11px] text-blue-400 flex items-center gap-1" data-testid="navbar-role-label">
                  <UserCheck className="w-3 h-3 inline" />
                  {formatRoleDisplayName(adminRole, rolesMap, language)}
                </div>
              </div>

              {/* Sign Out */}
              <button
                onClick={signOut}
                className="p-1.5 text-slate-400 hover:text-red-400 hover:bg-slate-800 rounded-md transition ml-1"
                title={t.signOut}
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
};
