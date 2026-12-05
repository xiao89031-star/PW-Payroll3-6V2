import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import {
  User,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  updateProfile,
  signOut as fbSignOut,
  onAuthStateChanged,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import { auth, testConnection } from '../firebase';
import {
  BOOTSTRAP_ADMIN_EMAIL,
  isBootstrapAdminEmail,
  ensureBootstrapAdminRecord,
  getDefaultPermissionsForRole,
  subscribeOwnAdminProfile,
} from '../services/db';

import { AdminRoleValue } from '../types';

export type AdminRole = AdminRoleValue | null;

export function formatFirebaseAuthError(err: unknown, fallback: string): string {
  const code = (err as any)?.code || '';
  const msg = err instanceof Error ? err.message : String(err || '');
  if (code === 'auth/operation-not-allowed') {
    return `邮箱密码登录尚未在 Firebase 项目 "${firebaseConfig.projectId}" 启用。请到 Firebase Console → Authentication → Sign-in method 开启 Email/Password。`;
  }
  if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
    return '邮箱或密码错误。请核对超级管理员为您分配的邮箱与密码，或点击「忘记密码？」通过邮件重置密码。';
  }
  if (code === 'auth/email-already-in-use') {
    return '该邮箱已存在登录密码。请直接登录，或点击「忘记密码？」重置密码。';
  }
  if (code === 'auth/weak-password') {
    return '密码强度不足，请至少使用 8 位字符。';
  }
  if (code === 'auth/unauthorized-domain') {
    const host = typeof window !== 'undefined' ? window.location.hostname : '';
    return `当前域名 "${host}" 尚未加入 Firebase 授权域名。请到 Firebase Console (${firebaseConfig.projectId}) → Authentication → Settings → Authorized domains 添加 "${host}"。`;
  }
  if (code === 'auth/too-many-requests') {
    return '尝试次数过多，请等待几分钟后再试。';
  }
  return msg || fallback;
}

interface AuthContextType {
  user: User | null;
  loading: boolean;
  isAuthorized: boolean;
  isDisabled: boolean;
  isEmailUnverified: boolean;
  adminRole: AdminRole;
  adminPermissions: string[];
  hasPermission: (perm: string) => boolean;
  isSuperAdmin: boolean;
  isViewer: boolean;
  isAdminChecking: boolean;
  signInWithEmail: (email: string, password: string) => Promise<void>;
  registerAdminAccount: (email: string, password: string, fullName?: string) => Promise<{ verificationSent: boolean }>;
  resendVerificationEmail: () => Promise<void>;
  refreshAuthProfile: () => Promise<void>;
  sendPasswordReset: (email: string) => Promise<void>;
  signOut: () => Promise<void>;
  authError: string | null;
  clearAuthError: () => void;
  bootstrapEmail: string;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  loading: true,
  isAuthorized: false,
  isDisabled: false,
  isEmailUnverified: false,
  adminRole: null,
  adminPermissions: [],
  hasPermission: () => false,
  isSuperAdmin: false,
  isViewer: false,
  isAdminChecking: false,
  signInWithEmail: async () => {},
  registerAdminAccount: async () => ({ verificationSent: false }),
  resendVerificationEmail: async () => {},
  refreshAuthProfile: async () => {},
  sendPasswordReset: async () => {},
  signOut: async () => {},
  authError: null,
  clearAuthError: () => {},
  bootstrapEmail: BOOTSTRAP_ADMIN_EMAIL,
});

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [isAuthorized, setIsAuthorized] = useState(false);
  const [isDisabled, setIsDisabled] = useState(false);
  const [isEmailUnverified, setIsEmailUnverified] = useState(false);
  const [adminRole, setAdminRole] = useState<AdminRole>(null);
  const [adminPermissions, setAdminPermissions] = useState<string[]>([]);
  const [isAdminChecking, setIsAdminChecking] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const profileUnsubRef = useRef<(() => void) | null>(null);

  const attachProfileListener = (currentUser: User) => {
    if (profileUnsubRef.current) {
      profileUnsubRef.current();
      profileUnsubRef.current = null;
    }

    if (!currentUser.email) {
      setIsAuthorized(false);
      setIsDisabled(false);
      setIsEmailUnverified(false);
      setAdminRole(null);
      setAdminPermissions([]);
      setIsAdminChecking(false);
      setLoading(false);
      return;
    }

    const emailLower = currentUser.email.toLowerCase().trim();
    const isBootstrap = isBootstrapAdminEmail(emailLower);
    const isPasswordProvider =
      currentUser.providerData?.some((provider) => provider?.providerId === 'password') ?? false;

    if (!currentUser.emailVerified && !isPasswordProvider) {
      setIsAuthorized(false);
      setIsDisabled(false);
      setIsEmailUnverified(true);
      setAdminRole(null);
      setAdminPermissions([]);
      setIsAdminChecking(false);
      setLoading(false);
      return;
    }

    setIsEmailUnverified(false);
    setIsAdminChecking(true);

    if (isBootstrap && currentUser.emailVerified) {
      ensureBootstrapAdminRecord(emailLower, currentUser.displayName || 'Super Admin').catch(
        () => {}
      );
    }

    profileUnsubRef.current = subscribeOwnAdminProfile(
      emailLower,
      currentUser.uid,
      (profile) => {
        const allowDirectLogin =
          Boolean(currentUser.emailVerified) ||
          (isPasswordProvider && profile.admin?.skipEmailVerification === true);

        if (profile.isAuthorized && !allowDirectLogin) {
          setIsAuthorized(false);
          setIsDisabled(false);
          setIsEmailUnverified(true);
          setAdminRole(null);
          setAdminPermissions([]);
          setIsAdminChecking(false);
          setLoading(false);
          return;
        }

        if (!profile.isAuthorized && !profile.isDisabled && !currentUser.emailVerified) {
          setIsAuthorized(false);
          setIsDisabled(false);
          setIsEmailUnverified(true);
          setAdminRole(null);
          setAdminPermissions([]);
          setIsAdminChecking(false);
          setLoading(false);
          return;
        }

        setIsEmailUnverified(false);
        setIsAuthorized(profile.isAuthorized);
        setIsDisabled(Boolean(profile.isDisabled));
        setAdminRole(profile.role);
        if (profile.isAuthorized && profile.role) {
          const perms =
            Array.isArray(profile.admin?.permissions) && profile.admin.permissions.length > 0
              ? profile.admin.permissions
              : getDefaultPermissionsForRole(profile.role);
          setAdminPermissions(perms);
        } else {
          setAdminPermissions([]);
        }
        setIsAdminChecking(false);
        setLoading(false);
      },
      () => {
        if (isBootstrap && currentUser.emailVerified) {
          setIsEmailUnverified(false);
          setIsAuthorized(true);
          setIsDisabled(false);
          setAdminRole('superadmin');
          setAdminPermissions(getDefaultPermissionsForRole('superadmin'));
        } else if (!currentUser.emailVerified) {
          setIsAuthorized(false);
          setIsDisabled(false);
          setIsEmailUnverified(true);
          setAdminRole(null);
          setAdminPermissions([]);
        } else {
          setIsAuthorized(false);
          setIsDisabled(false);
          setAdminRole(null);
          setAdminPermissions([]);
        }
        setIsAdminChecking(false);
        setLoading(false);
      }
    );
  };

  useEffect(() => {
    testConnection();

    // Support ?demo_admin=1 (and optional ?demo_role=hr_manager|viewer) for automated visual testing
    if (typeof window !== 'undefined' && window.location.search.includes('demo_admin=1')) {
      const params = new URLSearchParams(window.location.search);
      const demoRoleParam = params.get('demo_role');
      const role: AdminRole =
        demoRoleParam === 'hr_manager'
          ? 'hr_manager'
          : demoRoleParam === 'viewer'
          ? 'viewer'
          : 'superadmin';
      const demoEmail =
        role === 'hr_manager'
          ? 'hr.manager@primeway.demo'
          : role === 'viewer'
          ? 'viewer@primeway.demo'
          : BOOTSTRAP_ADMIN_EMAIL;
      const mockAdminUser = {
        uid: role === 'hr_manager' ? 'test_hr_manager_uid' : role === 'viewer' ? 'test_viewer_uid' : 'test_superadmin_uid',
        email: demoEmail,
        displayName:
          role === 'hr_manager'
            ? 'HR Manager (Demo)'
            : role === 'viewer'
            ? 'Auditor Viewer (Read-Only)'
            : 'HR Superadmin (Verified)',
        photoURL: null,
        emailVerified: true,
        isAnonymous: false,
        tenantId: null,
        providerData: [{ providerId: 'password', email: demoEmail }],
      } as unknown as User;
      setUser(mockAdminUser);
      setIsAuthorized(true);
      setIsDisabled(false);
      setIsEmailUnverified(false);
      const demoPermsParam = params.get('demo_perms');
      const resolvedPerms =
        demoPermsParam !== null
          ? demoPermsParam.split(',').map((s) => s.trim()).filter(Boolean)
          : getDefaultPermissionsForRole(role);
      setAdminRole(role);
      setAdminPermissions(resolvedPerms);
      setIsAdminChecking(false);
      setLoading(false);
      return;
    }

    const unsubscribeAuth = onAuthStateChanged(auth, (currentUser) => {
      if (profileUnsubRef.current) {
        profileUnsubRef.current();
        profileUnsubRef.current = null;
      }

      setUser(currentUser);
      setAuthError(null);

      if (currentUser && currentUser.email) {
        attachProfileListener(currentUser);
      } else {
        setIsAuthorized(false);
        setIsDisabled(false);
        setIsEmailUnverified(false);
        setAdminRole(null);
        setAdminPermissions([]);
        setIsAdminChecking(false);
        setLoading(false);
      }
    });

    return () => {
      if (profileUnsubRef.current) {
        profileUnsubRef.current();
        profileUnsubRef.current = null;
      }
      unsubscribeAuth();
    };
  }, []);

  const signInWithEmail = async (email: string, password: string) => {
    setAuthError(null);
    try {
      const cleanEmail = email.trim().toLowerCase();
      await signInWithEmailAndPassword(auth, cleanEmail, password);
    } catch (err: unknown) {
      console.warn('Email sign-in warning:', err);
      const msg = formatFirebaseAuthError(err, 'Sign-in failed. Please check your credentials.');
      setAuthError(msg);
      throw new Error(msg);
    }
  };

  const registerAdminAccount = async (email: string, password: string, fullName?: string) => {
    setAuthError(null);
    try {
      const cleanEmail = email.trim().toLowerCase();
      const cred = await createUserWithEmailAndPassword(auth, cleanEmail, password);
      if (fullName && fullName.trim()) {
        await updateProfile(cred.user, { displayName: fullName.trim() }).catch(() => {});
      }
      await sendEmailVerification(cred.user);
      setIsEmailUnverified(!cred.user.emailVerified);
      return { verificationSent: true };
    } catch (err: unknown) {
      console.warn('Admin registration warning:', err);
      const msg = formatFirebaseAuthError(err, 'Account activation failed. Please try again.');
      setAuthError(msg);
      throw new Error(msg);
    }
  };

  const resendVerificationEmail = async () => {
    setAuthError(null);
    if (!auth.currentUser) {
      throw new Error('No signed-in user found.');
    }
    try {
      await sendEmailVerification(auth.currentUser);
    } catch (err: unknown) {
      const msg = formatFirebaseAuthError(err, 'Failed to send verification email.');
      setAuthError(msg);
      throw new Error(msg);
    }
  };

  const refreshAuthProfile = async () => {
    setAuthError(null);
    if (!auth.currentUser) return;
    try {
      await auth.currentUser.reload();
      await auth.currentUser.getIdToken(true);
      const updatedUser = auth.currentUser;
      setUser({ ...updatedUser } as User);
      attachProfileListener(updatedUser);
    } catch (err: unknown) {
      const msg = formatFirebaseAuthError(err, 'Failed to refresh verification status.');
      setAuthError(msg);
      throw new Error(msg);
    }
  };

  const sendPasswordReset = async (email: string) => {
    setAuthError(null);
    try {
      const cleanEmail = email.trim().toLowerCase();
      await sendPasswordResetEmail(auth, cleanEmail);
    } catch (err: unknown) {
      const msg = formatFirebaseAuthError(err, 'Failed to send password reset email.');
      setAuthError(msg);
      throw new Error(msg);
    }
  };

  const signOut = async () => {
    try {
      if (profileUnsubRef.current) {
        profileUnsubRef.current();
        profileUnsubRef.current = null;
      }
      if (typeof window !== 'undefined' && window.location.search.includes('demo_admin=1')) {
        const url = new URL(window.location.href);
        url.searchParams.delete('demo_admin');
        url.searchParams.delete('demo_role');
        window.history.replaceState({}, '', url.pathname + (url.search ? url.search : ''));
      }
      await fbSignOut(auth);
      setUser(null);
      setIsAuthorized(false);
      setIsDisabled(false);
      setIsEmailUnverified(false);
      setAdminRole(null);
      setAdminPermissions([]);
      setAuthError(null);
    } catch (err: unknown) {
      console.error('Sign-out error:', err);
    }
  };

  const isSuperAdmin = adminRole === 'superadmin';
  const isViewer = adminRole === 'viewer';
  const hasPermission = (perm: string): boolean => {
    if (!isAuthorized) return false;
    if (isSuperAdmin) return true;
    return adminPermissions.includes(perm);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        isAuthorized,
        isDisabled,
        isEmailUnverified,
        adminRole,
        adminPermissions,
        hasPermission,
        isSuperAdmin,
        isViewer,
        isAdminChecking,
        signInWithEmail,
        registerAdminAccount,
        resendVerificationEmail,
        refreshAuthProfile,
        sendPasswordReset,
        signOut,
        authError,
        clearAuthError: () => setAuthError(null),
        bootstrapEmail: BOOTSTRAP_ADMIN_EMAIL,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
