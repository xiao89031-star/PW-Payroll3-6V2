import React, { useState, useEffect, useMemo } from 'react';
import { Admin, AdminRoleValue, Language, RoleDefinition } from '../types';
import { translations } from '../i18n/translations';
import {
  getAdmins,
  subscribeAdmins,
  addAdmin,
  updateAdminStatus,
  deleteAdmin,
  saveRoleDefinition,
  deleteRoleDefinition,
  ensureDefaultRolesSeeded,
  BOOTSTRAP_ADMIN_EMAIL,
  isBootstrapAdminEmail,
} from '../services/db';
import {
  CMS_PERMISSIONS,
  ALL_SUPERADMIN_PERMISSIONS,
  VIEWER_ALLOWED_PERMISSIONS,
  formatRoleDisplayName,
  isSystemRoleId,
  sanitizeRolePermissions,
  slugifyRoleName,
} from '../utils/rbac';
import {
  resolveCmsAccessUrl,
  buildAdminLoginUrl,
  deriveSharedAiStudioUrl,
  validatePublicCmsUrlInput,
  CmsUrlProbeStatus,
} from '../utils/cmsUrl';
import { buildAdminAuthHeaders, getApiUrl } from '../utils/apiClient';
import { useAuth } from '../context/AuthContext';
import { auth, provisionAdminEmailPassword, sendAdminPasswordReset } from '../firebase';
import {
  ShieldCheck,
  Shield,
  Plus,
  Trash2,
  X,
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Mail,
  Link2,
  Copy,
  Check,
  Ban,
  UserCheck,
  Globe,
  Edit3,
  RefreshCw,
  KeyRound,
  Eye,
  EyeOff,
  Wand2,
  Lock,
  Users,
} from 'lucide-react';

interface AdminAllowlistModalProps {
  language: Language;
  onClose: () => void;
}

export const AdminAllowlistModal: React.FC<AdminAllowlistModalProps> = ({
  language,
  onClose,
}) => {
  const { user, isSuperAdmin, rolesList, rolesMap, refreshRoles } = useAuth();
  const t = translations[language];
  const actorEmail = user?.email || BOOTSTRAP_ADMIN_EMAIL;

  const [activeModalTab, setActiveModalTab] = useState<'accounts' | 'roles'>('accounts');
  const [admins, setAdmins] = useState<Admin[]>([]);
  const [loading, setLoading] = useState(true);
  const [newEmail, setNewEmail] = useState('');
  const [newName, setNewName] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [newRole, setNewRole] = useState<AdminRoleValue>('hr_manager');
  const [submitting, setSubmitting] = useState(false);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{ id: string; email: string } | null>(null);
  const [issuedCredentials, setIssuedCredentials] = useState<{
    email: string;
    password: string;
    verificationSent: boolean;
  } | null>(null);
  const [copiedCredentials, setCopiedCredentials] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Role Management state (Centralized RBAC)
  const [selectedRoleId, setSelectedRoleId] = useState<string>('hr_manager');
  const [draftRoleName, setDraftRoleName] = useState<string>('HR Manager');
  const [draftRoleDescription, setDraftRoleDescription] = useState<string>('');
  const [draftRolePermissions, setDraftRolePermissions] = useState<string[]>([]);
  const [draftRoleReadOnly, setDraftRoleReadOnly] = useState<boolean>(false);
  const [savingRole, setSavingRole] = useState(false);
  const [deletingRoleId, setDeletingRoleId] = useState<string | null>(null);
  const [pendingDeleteRole, setPendingDeleteRole] = useState<RoleDefinition | null>(null);
  const [isCreatingRole, setIsCreatingRole] = useState(false);
  const [newRoleNameInput, setNewRoleNameInput] = useState('');
  const [newRoleDescInput, setNewRoleDescInput] = useState('');
  const [newRoleReadOnlyInput, setNewRoleReadOnlyInput] = useState(false);

  // Deployed CMS Access URL state
  const [cmsUrlLoading, setCmsUrlLoading] = useState(true);
  const [cmsAccessUrl, setCmsAccessUrl] = useState<string | null>(null);
  const [cmsLoginUrl, setCmsLoginUrl] = useState<string | null>(null);
  const [cmsUrlReachable, setCmsUrlReachable] = useState<boolean | null>(null);
  const [cmsUrlProbeStatus, setCmsUrlProbeStatus] = useState<CmsUrlProbeStatus | null>(null);
  const [cmsUrlUnavailableMsg, setCmsUrlUnavailableMsg] = useState<string | null>(null);
  const [suggestedSharedUrl, setSuggestedSharedUrl] = useState<string | null>(null);
  const [suggestedSharedReachable, setSuggestedSharedReachable] = useState(false);
  const [pwpayrollHostingReachable, setPwpayrollHostingReachable] = useState(false);
  const [showDeployGuide, setShowDeployGuide] = useState(false);
  const [isEditingUrl, setIsEditingUrl] = useState(false);
  const [customUrlInput, setCustomUrlInput] = useState('');
  const [savingUrl, setSavingUrl] = useState(false);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);

  const isDemoMode =
    typeof window !== 'undefined' &&
    window.location.search.includes('demo_admin=1') &&
    !auth.currentUser;

  const fetchAdminsOnce = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      if (isDemoMode) {
        setAdmins([]);
        setLoading(false);
        return;
      }
      const list = await getAdmins();
      setAdmins(list);
    } catch (err: any) {
      console.error(err);
      setErrorMsg(err?.message || 'Failed to load admin list from Firestore.');
    } finally {
      setLoading(false);
    }
  };

  const loadAccessUrl = async () => {
    setCmsUrlLoading(true);
    setUrlError(null);
    try {
      if (isDemoMode) {
        const demoSaved = (localStorage.getItem('hr_cms_public_url_override') || '').trim();
        const derived = deriveSharedAiStudioUrl(window.location.host);
        setSuggestedSharedUrl(derived);
        setSuggestedSharedReachable(false);
        setPwpayrollHostingReachable(false);
        const resolved = resolveCmsAccessUrl({
          publicCmsUrlEnv: demoSaved || (import.meta as any).env?.VITE_PUBLIC_CMS_URL,
          requestProtocol: window.location.protocol.replace(':', ''),
          requestHost: window.location.host,
        });
        if (resolved.available && resolved.url) {
          setCmsAccessUrl(resolved.url);
          setCmsLoginUrl(buildAdminLoginUrl(resolved.url));
          setCustomUrlInput(demoSaved || resolved.url);
          setCmsUrlUnavailableMsg(null);
          const isDemoUnpublished = resolved.url.includes('gen-lang-client-0566822470.web.app');
          setCmsUrlReachable(!isDemoUnpublished);
          setCmsUrlProbeStatus(isDemoUnpublished ? 'site_not_found' : 'live');
        } else {
          setCmsAccessUrl(null);
          setCmsLoginUrl(null);
          setCmsUrlReachable(false);
          setCmsUrlProbeStatus('site_not_found');
          setCustomUrlInput(demoSaved || '');
          setCmsUrlUnavailableMsg(
            resolved.message || 'CMS is not deployed yet and does not have a live deployed link.'
          );
        }
        return;
      }

      if (auth.currentUser) {
        const idToken = await auth.currentUser.getIdToken();
        const res = await fetch(getApiUrl('/api/system/access-url'), {
          headers: buildAdminAuthHeaders(idToken),
        });
        if (res.ok) {
          const data = await res.json();
          setSuggestedSharedUrl(data?.suggestedSharedUrl || deriveSharedAiStudioUrl(window.location.host));
          setSuggestedSharedReachable(Boolean(data?.suggestedSharedReachable));
          setPwpayrollHostingReachable(Boolean(data?.pwpayrollHostingReachable));
          if (data?.available && data?.url) {
            setCmsAccessUrl(data.url);
            setCmsLoginUrl(data.loginUrl || buildAdminLoginUrl(data.url));
            setCustomUrlInput(data.savedPublicUrl || data.url);
            setCmsUrlReachable(typeof data.reachable === 'boolean' ? data.reachable : null);
            setCmsUrlProbeStatus(data.probeStatus || null);
            setCmsUrlUnavailableMsg(null);
            return;
          }
          setCmsAccessUrl(null);
          setCmsLoginUrl(null);
          setCmsUrlReachable(false);
          setCmsUrlProbeStatus(data?.probeStatus || 'site_not_found');
          setCustomUrlInput(data?.savedPublicUrl || '');
          setCmsUrlUnavailableMsg(
            data?.message || 'CMS is not deployed to an independent public URL yet.'
          );
          return;
        }
      }

      // Fallback check using configured public env or current browser origin (rejects localhost and AI Studio dev auth-bridge URLs)
      setSuggestedSharedUrl(deriveSharedAiStudioUrl(window.location.host));
      setSuggestedSharedReachable(false);
      setPwpayrollHostingReachable(false);
      const resolved = resolveCmsAccessUrl({
        publicCmsUrlEnv: (import.meta as any).env?.VITE_PUBLIC_CMS_URL,
        requestProtocol: window.location.protocol.replace(':', ''),
        requestHost: window.location.host,
      });
      if (resolved.available && resolved.url) {
        setCmsAccessUrl(resolved.url);
        setCmsLoginUrl(buildAdminLoginUrl(resolved.url));
        setCustomUrlInput(resolved.url);
        setCmsUrlReachable(null);
        setCmsUrlProbeStatus(null);
        setCmsUrlUnavailableMsg(null);
      } else {
        setCmsAccessUrl(null);
        setCmsLoginUrl(null);
        setCmsUrlReachable(false);
        setCmsUrlProbeStatus('site_not_found');
        setCmsUrlUnavailableMsg(
          resolved.message || 'CMS is not deployed yet and does not have a live deployed link.'
        );
      }
    } catch {
      setCmsAccessUrl(null);
      setCmsLoginUrl(null);
      setCmsUrlReachable(false);
      setCmsUrlProbeStatus('unreachable');
      setCmsUrlUnavailableMsg('Unable to retrieve deployed CMS Access URL right now.');
    } finally {
      setCmsUrlLoading(false);
    }
  };

  useEffect(() => {
    if (!isSuperAdmin) {
      setLoading(false);
      setCmsUrlLoading(false);
      return;
    }

    let unsub: (() => void) | null = null;
    if (isDemoMode) {
      setAdmins([]);
      setLoading(false);
    } else if (auth.currentUser) {
      setLoading(true);
      ensureDefaultRolesSeeded(actorEmail).catch(() => {});
      unsub = subscribeAdmins(
        (list) => {
          setAdmins(list);
          setLoading(false);
        },
        () => {
          fetchAdminsOnce();
        }
      );
    } else {
      fetchAdminsOnce();
    }

    loadAccessUrl();

    return () => {
      if (unsub) unsub();
    };
  }, [isSuperAdmin]);

  const selectedRoleDef = useMemo(() => {
    return rolesMap[selectedRoleId] || rolesList[0];
  }, [rolesMap, rolesList, selectedRoleId]);

  useEffect(() => {
    if (!selectedRoleDef) return;
    setDraftRoleName(selectedRoleDef.name);
    setDraftRoleDescription(selectedRoleDef.description || '');
    setDraftRoleReadOnly(Boolean(selectedRoleDef.isReadOnly) || selectedRoleDef.roleId === 'viewer');
    setDraftRolePermissions(
      selectedRoleDef.roleId === 'superadmin'
        ? [...ALL_SUPERADMIN_PERMISSIONS]
        : [...(selectedRoleDef.permissions || [])]
    );
  }, [selectedRoleDef]);

  const handleSavePublicUrl = async (overrideRaw?: string) => {
    const rawValue = overrideRaw !== undefined ? overrideRaw : customUrlInput;
    const validation = validatePublicCmsUrlInput(rawValue);
    if (!validation.valid) {
      setUrlError(validation.error || 'Invalid URL');
      return;
    }

    const targetPublicUrl = validation.normalizedUrl;

    setSavingUrl(true);
    setUrlError(null);
    setNotice(null);
    try {
      if (isDemoMode) {
        if (targetPublicUrl) {
          const nextLoginUrl = buildAdminLoginUrl(targetPublicUrl);
          localStorage.setItem('hr_cms_public_url_override', targetPublicUrl);
          setCmsAccessUrl(targetPublicUrl);
          setCmsLoginUrl(nextLoginUrl);
          setCustomUrlInput(targetPublicUrl);
          setCmsUrlUnavailableMsg(null);
          const isDemoUnpublished = targetPublicUrl.includes('gen-lang-client-0566822470.web.app');
          setCmsUrlReachable(!isDemoUnpublished);
          setCmsUrlProbeStatus(isDemoUnpublished ? 'site_not_found' : 'live');
          setNotice(
            language === 'zh'
              ? `已更新管理员登录链接：${nextLoginUrl}`
              : `Updated admin login link to ${nextLoginUrl}`
          );
        } else {
          localStorage.removeItem('hr_cms_public_url_override');
          setCmsAccessUrl(null);
          setCmsLoginUrl(null);
          setCmsUrlReachable(false);
          setCmsUrlProbeStatus('site_not_found');
          setCustomUrlInput('');
          setNotice(language === 'zh' ? '已清除无效登录链接。' : 'Cleared custom login URL.');
        }
        setIsEditingUrl(false);
        return;
      }

      if (!auth.currentUser) {
        throw new Error('Authentication required to save CMS Login URL.');
      }
      const idToken = await auth.currentUser.getIdToken();
      const res = await fetch(getApiUrl('/api/system/access-url'), {
        method: 'POST',
        headers: buildAdminAuthHeaders(idToken, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ publicCmsUrl: targetPublicUrl || '' }),
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'Failed to save CMS Login URL.');
      }
      if (data.available && data.url) {
        setCmsAccessUrl(data.url);
        setCmsLoginUrl(data.loginUrl || buildAdminLoginUrl(data.url));
        setCustomUrlInput(data.savedPublicUrl || data.url);
        setCmsUrlReachable(typeof data.reachable === 'boolean' ? data.reachable : true);
        setCmsUrlProbeStatus(data.probeStatus || 'live');
        setCmsUrlUnavailableMsg(null);
      } else {
        setCmsAccessUrl(null);
        setCmsLoginUrl(null);
        setCmsUrlReachable(false);
        setCmsUrlProbeStatus(data?.probeStatus || 'site_not_found');
        setCustomUrlInput('');
        setCmsUrlUnavailableMsg(
          data?.message || 'CMS is not deployed to an independent public URL yet.'
        );
      }
      setIsEditingUrl(false);
      setNotice(
        data.loginUrl
          ? language === 'zh'
            ? `已保存管理员登录链接：${data.loginUrl}`
            : `Saved admin login link: ${data.loginUrl}`
          : language === 'zh'
          ? '已清除自定义登录域名。'
          : 'Cleared custom login URL.'
      );
    } catch (err: any) {
      setUrlError(err?.message || 'Failed to save CMS Login URL.');
    } finally {
      setSavingUrl(false);
    }
  };

  const handleCopyAccessUrl = async () => {
    const linkToCopy = cmsLoginUrl || cmsAccessUrl;
    if (!linkToCopy) return;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(linkToCopy);
      } else {
        throw new Error('Clipboard API unavailable');
      }
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      // Fallback copy via temporary input element
      try {
        const temp = document.createElement('textarea');
        temp.value = linkToCopy;
        temp.style.position = 'fixed';
        temp.style.opacity = '0';
        document.body.appendChild(temp);
        temp.select();
        document.execCommand('copy');
        document.body.removeChild(temp);
        setCopiedUrl(true);
        setTimeout(() => setCopiedUrl(false), 2000);
      } catch {
        setErrorMsg('Unable to copy link automatically. Please select and copy the URL manually.');
      }
    }
  };

  const generateStrongPassword = () => {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%';
    let generated = '';
    const array = new Uint32Array(12);
    if (typeof window !== 'undefined' && window.crypto?.getRandomValues) {
      window.crypto.getRandomValues(array);
      for (let i = 0; i < 12; i++) {
        generated += chars[array[i] % chars.length];
      }
    } else {
      for (let i = 0; i < 12; i++) {
        generated += chars[Math.floor(Math.random() * chars.length)];
      }
    }
    setNewPassword(generated);
    setShowNewPassword(true);
  };

  const handleCopyCredentials = async () => {
    if (!issuedCredentials) return;
    const loginLink = cmsLoginUrl || cmsAccessUrl || (typeof window !== 'undefined' ? window.location.origin : '');
    const text =
      language === 'zh'
        ? `HR 薪资系统登录凭据\n登录地址: ${loginLink}\n登录邮箱: ${issuedCredentials.email}\n登录密码: ${issuedCredentials.password}\n说明: 账号已立即启用，无需邮箱验证，可直接使用上述邮箱与密码登录。`
        : `HR Salary CMS Login Credentials\nURL: ${loginLink}\nEmail: ${issuedCredentials.email}\nPassword: ${issuedCredentials.password}\nNote: Account is active immediately (no email verification required). Sign in directly with this email and password.`;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
      } else {
        const temp = document.createElement('textarea');
        temp.value = text;
        temp.style.position = 'fixed';
        temp.style.opacity = '0';
        document.body.appendChild(temp);
        temp.select();
        document.execCommand('copy');
        document.body.removeChild(temp);
      }
      setCopiedCredentials(true);
      setTimeout(() => setCopiedCredentials(false), 2000);
    } catch {
      setErrorMsg('Unable to copy credentials automatically.');
    }
  };

  const handleAddAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSuperAdmin || !newEmail.trim()) return;

    const cleanEmail = newEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setErrorMsg(language === 'zh' ? '请输入有效的管理员邮箱地址。' : 'Please enter a valid email address.');
      return;
    }

    const trimmedPassword = newPassword.trim();
    if (trimmedPassword && trimmedPassword.length < 8) {
      setErrorMsg(language === 'zh' ? '初始登录密码至少需要 8 位字符。' : 'Assigned password must be at least 8 characters.');
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    setNotice(null);
    setIssuedCredentials(null);

    try {
      let provisionOutcome: { status: 'created' | 'already_exists'; verificationSent: boolean } | null = null;
      if (trimmedPassword && !isDemoMode) {
        provisionOutcome = await provisionAdminEmailPassword(cleanEmail, trimmedPassword, newName.trim());
      }

      const provisionedDirectLogin = provisionOutcome?.status === 'created';

      if (isDemoMode) {
        const demoItem: Admin = {
          id: cleanEmail,
          email: cleanEmail,
          name: newName.trim(),
          role: newRole,
          status: 'active',
          ...(trimmedPassword
            ? {
                skipEmailVerification: true,
                createdBySuperAdmin: true,
                authProvisionedBy: actorEmail,
              }
            : {}),
          createdAt: new Date().toISOString(),
        };
        setAdmins((prev) => [...prev.filter((a) => a.email !== cleanEmail), demoItem]);
        if (trimmedPassword) {
          provisionOutcome = { status: 'created', verificationSent: false };
        }
      } else {
        await addAdmin(
          {
            email: cleanEmail,
            name: newName.trim(),
            role: newRole,
            status: 'active',
            ...(provisionedDirectLogin
              ? {
                  skipEmailVerification: true,
                  createdBySuperAdmin: true,
                  authProvisionedBy: actorEmail,
                }
              : {}),
          },
          actorEmail
        );
      }

      const roleDisplay = formatRoleDisplayName(newRole, rolesMap, language);

      if (provisionOutcome?.status === 'created') {
        setIssuedCredentials({
          email: cleanEmail,
          password: trimmedPassword,
          verificationSent: false,
        });
        setNotice(
          language === 'zh'
            ? `已创建管理员 ${cleanEmail}（角色：${roleDisplay}）并分配密码。账号已立即启用，无需邮箱验证，可直接登录。`
            : `Created ${cleanEmail} (${roleDisplay}) with assigned password. Account is active immediately — no email verification required.`
        );
      } else if (provisionOutcome?.status === 'already_exists') {
        setNotice(
          language === 'zh'
            ? `已更新 ${cleanEmail} 的角色为 ${roleDisplay}。该邮箱已在登录系统中存在密码；如需更换密码，可点击下方列表的「重置密码」发送重置邮件。`
            : `Updated role (${roleDisplay}) for ${cleanEmail}. This email already has a password account; click Reset in the list below if needed.`
        );
      } else {
        setNotice(
          language === 'zh'
            ? `已将 ${cleanEmail}（${roleDisplay}）加入管理员白名单。`
            : `Added ${cleanEmail} (${roleDisplay}) as Active Admin.`
        );
      }

      setNewEmail('');
      setNewName('');
      setNewPassword('');
      setShowNewPassword(false);
      setNewRole('hr_manager');
    } catch (err: any) {
      console.error(err);
      setErrorMsg(err?.message || 'Failed to save admin to Firestore.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSendPasswordResetForAdmin = async (email: string) => {
    if (!isSuperAdmin || isDemoMode) return;
    setErrorMsg(null);
    setNotice(null);
    setActionBusyId(email);
    try {
      await sendAdminPasswordReset(email);
      setNotice(
        language === 'zh'
          ? `已向 ${email} 发送密码重置邮件（请提醒查收收件箱或垃圾邮件箱）。`
          : `Sent password reset email to ${email}.`
      );
    } catch (err: any) {
      setErrorMsg(err?.message || `Failed to send password reset email to ${email}.`);
    } finally {
      setActionBusyId(null);
    }
  };

  const handleRoleChange = async (admin: Admin, nextRole: AdminRoleValue) => {
    if (!isSuperAdmin) return;
    if (isBootstrapAdminEmail(admin.email)) return;
    setErrorMsg(null);
    setNotice(null);
    setActionBusyId(admin.email);
    try {
      if (isDemoMode) {
        setAdmins((prev) =>
          prev.map((a) => (a.email === admin.email ? { ...a, role: nextRole } : a))
        );
      } else {
        await addAdmin(
          {
            ...admin,
            role: nextRole,
            status: admin.status || 'active',
          },
          actorEmail
        );
      }
      const nextRoleName = formatRoleDisplayName(nextRole, rolesMap, language);
      setNotice(
        language === 'zh'
          ? `已将 ${admin.email} 的角色更新为「${nextRoleName}」，其操作权限已自动同步生效。`
          : `Updated ${admin.email} role to ${nextRoleName}. Permissions updated automatically.`
      );
    } catch (err: any) {
      console.error(err);
      setErrorMsg(err?.message || 'Failed to update admin role in Firestore.');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleToggleStatus = async (admin: Admin) => {
    if (!isSuperAdmin) return;
    if (isBootstrapAdminEmail(admin.email)) {
      setErrorMsg('Cannot disable the root Super Admin.');
      return;
    }

    const currentStatus = admin.status === 'disabled' ? 'disabled' : 'active';
    const nextStatus = currentStatus === 'disabled' ? 'active' : 'disabled';

    setErrorMsg(null);
    setNotice(null);
    setActionBusyId(admin.email);
    try {
      if (isDemoMode) {
        setAdmins((prev) =>
          prev.map((a) => (a.email === admin.email ? { ...a, status: nextStatus } : a))
        );
      } else {
        await updateAdminStatus(admin.id || admin.email, admin.email, nextStatus, actorEmail);
      }
      setNotice(
        nextStatus === 'disabled'
          ? `Disabled access for ${admin.email}. They have been blocked immediately.`
          : `Re-enabled access for ${admin.email}.`
      );
    } catch (err: any) {
      console.error(err);
      setErrorMsg(err?.message || 'Failed to update admin status in Firestore.');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleConfirmDeleteAdmin = async () => {
    if (!isSuperAdmin || !pendingDelete) return;
    const { id: adminId, email } = pendingDelete;
    if (isBootstrapAdminEmail(email)) {
      setErrorMsg('Cannot remove the root Super Admin.');
      setPendingDelete(null);
      return;
    }

    setErrorMsg(null);
    setNotice(null);
    setActionBusyId(email);
    try {
      if (isDemoMode) {
        setAdmins((prev) => prev.filter((a) => a.email.toLowerCase() !== email.toLowerCase()));
      } else {
        await deleteAdmin(adminId, email, actorEmail);
      }
      setNotice(`Removed ${email} from HR Admin allowlist and revoked access.`);
      setPendingDelete(null);
    } catch (err: any) {
      console.error(err);
      setErrorMsg(err?.message || 'Failed to remove admin from Firestore.');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleSaveRoleConfig = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!isSuperAdmin || !selectedRoleDef || selectedRoleDef.roleId === 'superadmin') return;

    const cleanName = draftRoleName.trim();
    if (!cleanName) {
      setErrorMsg(language === 'zh' ? '请输入角色名称。' : 'Role name is required.');
      return;
    }

    setSavingRole(true);
    setErrorMsg(null);
    setNotice(null);
    try {
      const saved = await saveRoleDefinition(
        {
          roleId: selectedRoleDef.roleId,
          name: cleanName,
          description: draftRoleDescription.trim(),
          permissions: sanitizeRolePermissions(
            selectedRoleDef.roleId,
            draftRolePermissions,
            draftRoleReadOnly
          ),
          isReadOnly: selectedRoleDef.roleId === 'viewer' ? true : draftRoleReadOnly,
        },
        actorEmail
      );
      await refreshRoles();
      setNotice(
        language === 'zh'
          ? `已保存角色「${saved.name}」的权限配置，所有分配该角色的管理员权限已立即生效。`
          : `Saved permissions for role "${saved.name}". Changes apply immediately to all admins assigned to this role.`
      );
    } catch (err: any) {
      console.error(err);
      setErrorMsg(err?.message || 'Failed to save role permissions.');
    } finally {
      setSavingRole(false);
    }
  };

  const handleCreateCustomRole = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSuperAdmin) return;
    const cleanName = newRoleNameInput.trim();
    if (!cleanName) {
      setErrorMsg(language === 'zh' ? '请输入新角色名称。' : 'Please enter a name for the new role.');
      return;
    }

    const slug = slugifyRoleName(cleanName);
    if (!slug) {
      setErrorMsg(
        language === 'zh'
          ? '角色名称至少需要包含英文或数字以生成角色标识。'
          : 'Role name must contain letters or numbers.'
      );
      return;
    }
    if (rolesMap[slug]) {
      setErrorMsg(
        language === 'zh'
          ? `已存在标识为 "${slug}" 的角色，请换一个名称。`
          : `A role with identifier "${slug}" already exists.`
      );
      return;
    }

    setSavingRole(true);
    setErrorMsg(null);
    setNotice(null);
    try {
      const initialPerms = newRoleReadOnlyInput
        ? ['employees', 'payroll', 'leave_view', 'audit_logs']
        : ['employees', 'payroll', 'leave_view'];
      const created = await saveRoleDefinition(
        {
          roleId: slug,
          name: cleanName,
          description: newRoleDescInput.trim(),
          permissions: initialPerms,
          isReadOnly: newRoleReadOnlyInput,
        },
        actorEmail
      );
      await refreshRoles();
      setSelectedRoleId(created.roleId);
      setIsCreatingRole(false);
      setNewRoleNameInput('');
      setNewRoleDescInput('');
      setNewRoleReadOnlyInput(false);
      setNotice(
        language === 'zh'
          ? `已创建新角色「${created.name}」。请在下方勾选该角色可访问的功能模块并保存。`
          : `Created role "${created.name}". Configure its permissions below.`
      );
    } catch (err: any) {
      console.error(err);
      setErrorMsg(err?.message || 'Failed to create role.');
    } finally {
      setSavingRole(false);
    }
  };

  const handleConfirmDeleteRole = async () => {
    if (!isSuperAdmin || !pendingDeleteRole) return;
    if (isSystemRoleId(pendingDeleteRole.roleId)) {
      setErrorMsg(language === 'zh' ? '系统内置角色不可删除。' : 'System roles cannot be deleted.');
      setPendingDeleteRole(null);
      return;
    }

    setDeletingRoleId(pendingDeleteRole.roleId);
    setErrorMsg(null);
    setNotice(null);
    try {
      await deleteRoleDefinition(pendingDeleteRole.roleId, actorEmail);
      await refreshRoles();
      setPendingDeleteRole(null);
      setSelectedRoleId('hr_manager');
      setNotice(
        language === 'zh'
          ? `已删除自定义角色「${pendingDeleteRole.name}」。`
          : `Deleted custom role "${pendingDeleteRole.name}".`
      );
    } catch (err: any) {
      console.error(err);
      setErrorMsg(err?.message || 'Failed to delete role.');
    } finally {
      setDeletingRoleId(null);
    }
  };

  const configuredAdmins = admins.filter(
    (a) => !isBootstrapAdminEmail(a.email)
  );

  const adminCountByRole = useMemo(() => {
    const counts: Record<string, number> = { superadmin: 1 };
    for (const a of configuredAdmins) {
      counts[a.role] = (counts[a.role] || 0) + 1;
    }
    return counts;
  }, [configuredAdmins]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/65 backdrop-blur-xs">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-2xl w-full max-h-[90vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-5 h-5 text-emerald-400" />
            <div>
              <h3 className="font-bold text-base">{t.adminsTitle}</h3>
              <p className="text-xs text-slate-400">{t.adminsSubtitle}</p>
            </div>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-white transition" aria-label="Close">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Subheader Tabs (Super Admin only) */}
        {isSuperAdmin && (
          <div className="px-6 pt-3 pb-0 bg-slate-50 border-b border-slate-200 flex items-center gap-2 shrink-0">
            <button
              type="button"
              data-testid="admin-tab-accounts"
              onClick={() => {
                setActiveModalTab('accounts');
                setErrorMsg(null);
              }}
              className={`flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold border-b-2 transition ${
                activeModalTab === 'accounts'
                  ? 'border-blue-600 text-blue-700 bg-white rounded-t-lg'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              <span>{language === 'zh' ? '管理员账号分配' : 'Authorized Accounts'}</span>
              <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-slate-200 text-slate-700">
                {configuredAdmins.length + 1}
              </span>
            </button>
            <button
              type="button"
              data-testid="admin-tab-roles"
              onClick={() => {
                setActiveModalTab('roles');
                setErrorMsg(null);
              }}
              className={`flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold border-b-2 transition ${
                activeModalTab === 'roles'
                  ? 'border-blue-600 text-blue-700 bg-white rounded-t-lg'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              <Shield className="w-3.5 h-3.5" />
              <span>{language === 'zh' ? '角色权限配置 (RBAC)' : 'Role Permissions'}</span>
              <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-blue-100 text-blue-700">
                {rolesList.length}
              </span>
            </button>
          </div>
        )}

        {/* Temporary 2-second Toast Notification */}
        {copiedUrl && (
          <div
            data-testid="copy-cms-url-toast"
            className="fixed bottom-6 right-6 z-[60] bg-slate-900 text-white px-4 py-2.5 rounded-xl shadow-xl border border-emerald-500/40 flex items-center gap-2 text-xs font-semibold"
          >
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>{language === 'zh' ? '已复制登录链接' : 'CMS Link Copied'}</span>
          </div>
        )}

        {/* Scrollable Content */}
        <div className="p-6 space-y-5 overflow-y-auto flex-1">
          {!isSuperAdmin ? (
            <div className="bg-red-50 border border-red-200 text-red-800 p-4 rounded-xl text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
              <span>Access denied. Only Super Admins can manage HR administrator permissions.</span>
            </div>
          ) : (
            <>
              {errorMsg && (
                <div className="bg-red-50 border border-red-200 text-red-800 p-3 rounded-xl text-xs flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
                  <span>{errorMsg}</span>
                </div>
              )}

              {notice && (
                <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 p-3 rounded-xl text-xs flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>{notice}</span>
                </div>
              )}

              {activeModalTab === 'accounts' ? (
                <>
              {/* Deployed CMS Admin Login Link & Copy Link */}
              <div className="bg-blue-50/70 border border-blue-200 rounded-xl p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-blue-950">
                    <Link2 className="w-4 h-4 text-blue-600 shrink-0" />
                    <span>
                      {language === 'zh' ? 'CMS 管理员登录链接 (可复制发给其他人)' : 'CMS Admin Login Link'}
                    </span>
                    {!cmsUrlLoading && cmsLoginUrl && cmsUrlReachable === true && (
                      <span
                        data-testid="cms-url-live-badge"
                        className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 border border-emerald-200"
                      >
                        {language === 'zh' ? '已上线可访问' : 'Live'}
                      </span>
                    )}
                    {!cmsUrlLoading && cmsLoginUrl && cmsUrlReachable === false && (
                      <span
                        data-testid="cms-url-dead-badge"
                        className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-red-100 text-red-800 border border-red-200"
                      >
                        {language === 'zh' ? '未部署 (404)' : 'Not Deployed (404)'}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    {copiedUrl && (
                      <span
                        data-testid="copy-cms-url-feedback"
                        className="text-[11px] font-semibold text-emerald-700 flex items-center gap-1"
                      >
                        <Check className="w-3.5 h-3.5" />
                        {language === 'zh' ? '已复制链接' : 'CMS Link Copied'}
                      </span>
                    )}
                    <button
                      type="button"
                      disabled={cmsUrlLoading}
                      onClick={() => loadAccessUrl()}
                      data-testid="recheck-cms-url-btn"
                      className="flex items-center gap-1 text-[11px] font-semibold text-slate-600 hover:text-blue-800 px-2 py-0.5 rounded hover:bg-blue-100/70 transition disabled:opacity-50"
                      title={language === 'zh' ? '重新检测链接是否已上线' : 'Re-check URL reachability'}
                    >
                      <RefreshCw className={`w-3 h-3 ${cmsUrlLoading ? 'animate-spin' : ''}`} />
                      <span>{language === 'zh' ? '检测' : 'Check'}</span>
                    </button>
                    {cmsLoginUrl && !isEditingUrl && (
                      <button
                        type="button"
                        onClick={() => {
                          setCustomUrlInput(cmsAccessUrl || '');
                          setUrlError(null);
                          setIsEditingUrl(true);
                        }}
                        data-testid="edit-cms-url-btn"
                        className="flex items-center gap-1 text-[11px] font-semibold text-blue-700 hover:text-blue-900 px-2 py-0.5 rounded hover:bg-blue-100/70 transition"
                      >
                        <Edit3 className="w-3 h-3" />
                        <span>{language === 'zh' ? '修改域名' : 'Configure'}</span>
                      </button>
                    )}
                  </div>
                </div>

                {cmsUrlLoading ? (
                  <p className="text-[11px] text-slate-500">
                    {language === 'zh' ? '正在检测正式登录链接连通性...' : 'Checking live CMS Login URL reachability...'}
                  </p>
                ) : cmsLoginUrl && !isEditingUrl ? (
                  <div className="space-y-2">
                    {cmsUrlReachable === false && (
                      <div
                        data-testid="cms-url-unreachable-warning"
                        className="text-[11px] text-red-900 bg-red-50 border border-red-200 rounded-lg p-2.5 space-y-2"
                      >
                        <div className="flex items-start gap-2">
                          <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                          <div>
                            <div className="font-bold">
                              {cmsUrlProbeStatus === 'site_not_found'
                                ? language === 'zh'
                                  ? '当前链接返回 404 (Site Not Found)，在其他浏览器打不开！'
                                  : 'This URL currently returns 404 (Site Not Found) in other browsers!'
                                : language === 'zh'
                                ? '当前链接无法从公网直接打开，其他浏览器会登录失败。'
                                : 'This URL is not publicly reachable from other browsers.'}
                            </div>
                            <p className="text-red-800/90 mt-0.5">
                              {language === 'zh'
                                ? '原因：该域名尚未部署应用。请先点击 AI Studio 右上角「Share / Deploy」发布应用，或按下方指引部署 https://pwpayroll.web.app。'
                                : 'Reason: No app is deployed on this host yet. Click Share / Deploy in AI Studio first, or deploy https://pwpayroll.web.app using the steps below.'}
                            </p>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 pl-6">
                          {suggestedSharedReachable && suggestedSharedUrl && (
                            <button
                              type="button"
                              disabled={savingUrl}
                              onClick={() => handleSavePublicUrl(suggestedSharedUrl)}
                              className="px-2.5 py-1 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-[11px] transition"
                            >
                              {language === 'zh' ? '切换为已上线共享链接' : 'Switch to Live Shared URL'}
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={savingUrl}
                            onClick={() => handleSavePublicUrl('')}
                            data-testid="clear-dead-cms-url-btn"
                            className="px-2.5 py-1 rounded-md bg-white border border-red-300 text-red-700 hover:bg-red-100/60 font-semibold text-[11px] transition"
                          >
                            {language === 'zh' ? '清除此无效链接' : 'Clear Invalid Link'}
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        readOnly
                        value={cmsLoginUrl}
                        data-testid="cms-access-url-input"
                        onClick={(e) => (e.target as HTMLInputElement).select()}
                        className={`flex-1 min-w-0 px-2.5 py-1.5 text-xs font-mono bg-white border rounded-lg select-all ${
                          cmsUrlReachable === false
                            ? 'border-red-300 text-red-700 line-through'
                            : 'border-blue-200 text-slate-800'
                        }`}
                      />
                      <button
                        type="button"
                        onClick={handleCopyAccessUrl}
                        disabled={cmsUrlReachable === false}
                        data-testid="copy-cms-url-btn"
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold shrink-0 transition disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        {copiedUrl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                        <span>{language === 'zh' ? '复制链接' : 'Copy Link'}</span>
                      </button>
                    </div>
                    <p className="text-[11px] text-slate-600">
                      {language === 'zh'
                        ? '默认登录路径为 /pwpayroll；如绑定含 pwpayroll 的短域名（如 https://pwpayroll.web.app）或短链接，将自动精简为最短地址。记得将域名加入 Firebase Authorized domains。'
                        : 'Default login path is /pwpayroll. If you bind a short domain containing pwpayroll (e.g. https://pwpayroll.web.app) or a custom short link, no extra suffix is added. Ensure the domain is in Firebase Authorized domains.'}
                    </p>
                  </div>
                ) : (
                  <div data-testid="cms-url-config-panel" className="space-y-2.5">
                    {!cmsLoginUrl && (
                      <div className="text-[11px] text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-2 space-y-1">
                        <div className="font-bold">
                          {language === 'zh'
                            ? '当前应用尚未发布到公网，无法直接在其他浏览器打开登录'
                            : 'App is not deployed to a public URL yet'}
                        </div>
                        <div>
                          {language === 'zh'
                            ? '请先点击 AI Studio 右上角「Share / Deploy」发布应用，发布后点击右上角「检测」即可自动获取可跨浏览器登录的链接；如已部署 https://pwpayroll.web.app 或自定义域名，可在下方填入：'
                            : cmsUrlUnavailableMsg || 'Click Share / Deploy in AI Studio first, then click Check above. If you already deployed https://pwpayroll.web.app or a custom domain, enter it below:'}
                        </div>
                      </div>
                    )}

                    <div className="flex items-center gap-2">
                      <input
                        type="url"
                        value={customUrlInput}
                        onChange={(e) => {
                          setCustomUrlInput(e.target.value);
                          if (urlError) setUrlError(null);
                        }}
                        placeholder="https://pwpayroll.web.app"
                        data-testid="custom-cms-url-input"
                        className="flex-1 min-w-0 px-2.5 py-1.5 text-xs font-mono bg-white border border-blue-300 rounded-lg text-slate-800"
                      />
                      <button
                        type="button"
                        disabled={savingUrl}
                        onClick={() => handleSavePublicUrl()}
                        data-testid="save-cms-url-btn"
                        className="px-3 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold shrink-0 transition disabled:opacity-50"
                      >
                        {savingUrl
                          ? language === 'zh' ? '验证中...' : 'Checking...'
                          : language === 'zh' ? '验证并保存' : 'Verify & Save'}
                      </button>
                      {isEditingUrl && (
                        <button
                          type="button"
                          onClick={() => {
                            setIsEditingUrl(false);
                            setUrlError(null);
                          }}
                          className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-700 text-xs font-semibold hover:bg-slate-50"
                        >
                          {t.cancel}
                        </button>
                      )}
                    </div>

                    {(suggestedSharedReachable || pwpayrollHostingReachable) && (
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span className="text-slate-500 flex items-center gap-1">
                          <Globe className="w-3 h-3" />
                          {language === 'zh' ? '已上线地址快速填入：' : 'Live URLs:'}
                        </span>
                        {pwpayrollHostingReachable && (
                          <button
                            type="button"
                            onClick={() => setCustomUrlInput('https://pwpayroll.web.app')}
                            data-testid="quickfill-pwpayroll-url-btn"
                            className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-300 text-emerald-800 hover:bg-emerald-100 font-mono text-[10px]"
                          >
                            https://pwpayroll.web.app ✓
                          </button>
                        )}
                        {suggestedSharedReachable && suggestedSharedUrl && (
                          <button
                            type="button"
                            onClick={() => setCustomUrlInput(suggestedSharedUrl)}
                            data-testid="quickfill-shared-url-btn"
                            className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-300 text-emerald-800 hover:bg-emerald-100 font-mono text-[10px]"
                          >
                            Shared URL (ais-pre) ✓
                          </button>
                        )}
                      </div>
                    )}

                    {urlError && (
                      <div data-testid="cms-url-error" className="text-[11px] text-red-700 bg-red-50 border border-red-200 rounded-lg px-2.5 py-1.5">
                        {urlError}
                      </div>
                    )}
                  </div>
                )}

                {/* Collapsible Deployment & https://pwpayroll.web.app Guide */}
                <div className="pt-1 border-t border-blue-200/70">
                  <button
                    type="button"
                    onClick={() => setShowDeployGuide((prev) => !prev)}
                    data-testid="toggle-deploy-guide-btn"
                    className="text-[11px] font-semibold text-blue-700 hover:text-blue-900 flex items-center gap-1"
                  >
                    <Globe className="w-3 h-3" />
                    <span>
                      {language === 'zh'
                        ? showDeployGuide
                          ? '收起上线与 https://pwpayroll.web.app 配置指引'
                          : '如何让其他浏览器正常登录 / 启用 https://pwpayroll.web.app？'
                        : showDeployGuide
                        ? 'Hide deployment & pwpayroll.web.app guide'
                        : 'How to enable cross-browser login / https://pwpayroll.web.app?'}
                    </span>
                  </button>
                  {showDeployGuide && (
                    <div
                      data-testid="deploy-guide-panel"
                      className="mt-2 text-[11px] text-slate-700 bg-white border border-blue-200/80 rounded-lg p-2.5 space-y-2 leading-relaxed"
                    >
                      <div>
                        <span className="font-bold text-slate-900">
                          {language === 'zh' ? '方式一（最快 · 1 分钟）：AI Studio 一键发布' : 'Option 1 (Fastest): Deploy via AI Studio'}
                        </span>
                        <p className="text-slate-600 mt-0.5">
                          {language === 'zh'
                            ? '点击页面右上角「Share / Deploy」部署到 Cloud Run → 将生成的域名加入 Firebase Console → Authentication → Settings → Authorized domains → 返回本页点击「检测」即可自动获取可用链接。'
                            : 'Click Share / Deploy in AI Studio → add the deployed hostname to Firebase Console → Authentication → Settings → Authorized domains → click Check above.'}
                        </p>
                      </div>
                      <div>
                        <span className="font-bold text-slate-900">
                          {language === 'zh' ? '方式二（固定短域名）：启用 https://pwpayroll.web.app' : 'Option 2 (Short Domain): Launch https://pwpayroll.web.app'}
                        </span>
                        <p className="text-slate-600 mt-0.5">
                          {language === 'zh'
                            ? '1) 先完成方式一获取后端 Cloud Run 地址；2) 在本地执行以下命令创建并部署 Firebase Hosting 站点 pwpayroll；3) 在 Firebase Authorized domains 加入 pwpayroll.web.app：'
                            : '1) Deploy backend via Option 1; 2) Run the commands below locally to create & deploy site pwpayroll; 3) Add pwpayroll.web.app to Firebase Authorized domains:'}
                        </p>
                        <pre className="mt-1 bg-slate-900 text-emerald-300 rounded p-2 text-[10px] font-mono overflow-x-auto select-all">{`firebase login
firebase hosting:sites:create pwpayroll --project gen-lang-client-0566822470
VITE_API_BASE_URL=<你的CloudRun地址> npm run build
firebase deploy --only hosting --project gen-lang-client-0566822470`}</pre>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {issuedCredentials && (
                <div
                  data-testid="issued-admin-credentials-card"
                  className="bg-blue-50 border border-blue-300 rounded-xl p-3.5 text-xs space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-bold text-blue-950 flex items-center gap-1.5">
                      <KeyRound className="w-4 h-4 text-blue-700" />
                      <span>
                        {language === 'zh' ? '新管理员登录凭据（请复制发给员工）' : 'Assigned Admin Login Credentials'}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={handleCopyCredentials}
                      className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-blue-700 hover:bg-blue-800 text-white font-semibold text-[11px] transition"
                    >
                      {copiedCredentials ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedCredentials ? (language === 'zh' ? '已复制' : 'Copied') : (language === 'zh' ? '复制账号密码' : 'Copy Credentials')}</span>
                    </button>
                  </div>
                  <div className="bg-white border border-blue-200 rounded-lg p-2.5 font-mono text-[11px] text-slate-800 space-y-1">
                    <div>
                      <span className="text-slate-500">{language === 'zh' ? '登录邮箱: ' : 'Email: '}</span>
                      <span className="font-bold">{issuedCredentials.email}</span>
                    </div>
                    <div>
                      <span className="text-slate-500">{language === 'zh' ? '初始密码: ' : 'Password: '}</span>
                      <span className="font-bold">{issuedCredentials.password}</span>
                    </div>
                  </div>
                  <p className="text-[11px] text-blue-900/90">
                    {language === 'zh'
                      ? '提示：该账号已立即激活，无需邮件验证。管理员可直接使用上方邮箱与密码登录。'
                      : 'Active immediately: No email verification required. The admin can sign in directly with this email and password.'}
                  </p>
                </div>
              )}

              {/* In-Modal Delete Confirmation Bar (No browser window.confirm) */}
              {pendingDelete && (
                <div
                  data-testid="confirm-delete-admin-panel"
                  className="bg-red-50 border border-red-300 rounded-xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                >
                  <div className="text-red-900">
                    <div className="font-bold">Remove administrator permanently?</div>
                    <div className="text-red-700 mt-0.5">
                      <span className="font-mono font-semibold">{pendingDelete.email}</span> will immediately lose CMS access.
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setPendingDelete(null)}
                      className="px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-700 font-semibold hover:bg-slate-50"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={handleConfirmDeleteAdmin}
                      disabled={actionBusyId === pendingDelete.email}
                      data-testid="confirm-delete-admin-btn"
                      className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white font-semibold disabled:opacity-50"
                    >
                      {actionBusyId === pendingDelete.email ? 'Deleting...' : 'Confirm Delete'}
                    </button>
                  </div>
                </div>
              )}

              {/* Add Admin Form */}
              <form onSubmit={handleAddAdmin} className="bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-3">
                <h4 className="text-xs font-bold text-slate-900 uppercase tracking-wider">
                  {t.addAdmin}
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                      {t.adminEmail}
                    </label>
                    <input
                      type="email"
                      required
                      value={newEmail}
                      onChange={(e) => setNewEmail(e.target.value)}
                      placeholder="hr.manager@company.com"
                      data-testid="new-admin-email-input"
                      className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-300 font-mono bg-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                      {language === 'zh' ? '姓名 (可选)' : 'Full Name'}
                    </label>
                    <input
                      type="text"
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      placeholder="HR Officer"
                      data-testid="new-admin-name-input"
                      className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-300 bg-white"
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[11px] font-semibold text-slate-600">
                      {language === 'zh' ? '分配初始密码 (至少8位，留空则仅加入白名单)' : 'Assign Initial Password (min 8 chars, optional if account exists)'}
                    </label>
                    <button
                      type="button"
                      onClick={generateStrongPassword}
                      className="flex items-center gap-1 text-[11px] font-semibold text-blue-700 hover:text-blue-900"
                    >
                      <Wand2 className="w-3 h-3" />
                      <span>{language === 'zh' ? '随机生成密码' : 'Generate Password'}</span>
                    </button>
                  </div>
                  <div className="relative">
                    <input
                      type={showNewPassword ? 'text' : 'password'}
                      minLength={newPassword ? 8 : undefined}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder={language === 'zh' ? '输入或点击右上角随机生成初始密码' : 'Enter initial password or click Generate'}
                      data-testid="new-admin-password-input"
                      className="w-full px-3 py-1.5 pr-9 text-xs rounded-lg border border-slate-300 font-mono bg-white"
                    />
                    <button
                      type="button"
                      onClick={() => setShowNewPassword((prev) => !prev)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                      aria-label={showNewPassword ? 'Hide password' : 'Show password'}
                    >
                      {showNewPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <label className="text-[11px] font-semibold text-slate-600">
                      {t.adminRole}:
                    </label>
                    <select
                      value={newRole}
                      onChange={(e) => setNewRole(e.target.value as AdminRoleValue)}
                      data-testid="new-admin-role-select"
                      className="text-xs px-2.5 py-1 rounded-lg border border-slate-300 bg-white font-medium"
                    >
                      {rolesList.map((r) => (
                        <option key={r.roleId} value={r.roleId}>
                          {formatRoleDisplayName(r.roleId, rolesMap, language)}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => setActiveModalTab('roles')}
                      data-testid="goto-role-permissions-link"
                      className="text-[11px] font-semibold text-blue-700 hover:text-blue-900 hover:underline"
                    >
                      {language === 'zh' ? '配置角色权限 →' : 'Configure Role Permissions →'}
                    </button>
                  </div>

                  <button
                    type="submit"
                    disabled={submitting}
                    data-testid="submit-add-admin-btn"
                    className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold shadow transition disabled:opacity-50"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{submitting ? 'Saving...' : language === 'zh' ? '保存并分配' : 'Add Admin'}</span>
                  </button>
                </div>
              </form>

              {/* List of Admins */}
              <div>
                <h4 className="text-xs font-bold text-slate-800 uppercase tracking-wider mb-2">
                  Authorized Accounts ({configuredAdmins.length + 1})
                </h4>

                <div className="divide-y divide-slate-100 max-h-64 overflow-y-auto border border-slate-200 rounded-xl">
                  {/* Permanent Bootstrap Superadmin */}
                  <div className="p-3 bg-blue-50/50 flex items-center justify-between text-xs">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Mail className="w-4 h-4 text-blue-600 shrink-0" />
                      <div className="min-w-0">
                        <div className="font-mono font-bold text-slate-900 truncate">{BOOTSTRAP_ADMIN_EMAIL}</div>
                        <div className="text-[10px] text-blue-700 font-semibold">Root Superadmin (Platform Default)</div>
                      </div>
                    </div>
                    <span className="bg-blue-200/60 text-blue-800 text-[10px] font-semibold px-2 py-0.5 rounded shrink-0">
                      Permanent
                    </span>
                  </div>

                  {loading && (
                    <div className="p-3 text-center text-slate-400 text-xs">Loading administrators...</div>
                  )}

                  {/* Firestore Configured Admins */}
                  {!loading &&
                    configuredAdmins.map((a) => {
                      const isDisabled = a.status === 'disabled';
                      const isBusy = actionBusyId === a.email;
                      const roleLabel = formatRoleDisplayName(a.role, rolesMap, language);
                      return (
                        <div
                          key={a.id || a.email}
                          data-testid={`admin-row-${a.email}`}
                          className={`p-3 text-xs ${
                            isDisabled ? 'bg-slate-50/90 opacity-80' : 'hover:bg-slate-50'
                          }`}
                        >
                          <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <Mail className={`w-4 h-4 shrink-0 ${isDisabled ? 'text-slate-300' : 'text-slate-400'}`} />
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="font-mono font-medium text-slate-800 truncate">{a.email}</span>
                                  <span
                                    className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                                      isDisabled
                                        ? 'bg-amber-100 text-amber-800'
                                        : 'bg-emerald-100 text-emerald-800'
                                    }`}
                                  >
                                    {isDisabled ? 'Disabled' : 'Active'}
                                  </span>
                                </div>
                                <div className="text-[10px] text-slate-400 truncate">
                                  {a.name || 'Admin'} • {roleLabel}
                                </div>
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5 flex-wrap justify-end shrink-0">
                              <select
                                value={a.role}
                                disabled={isBusy}
                                onChange={(e) => handleRoleChange(a, e.target.value as AdminRoleValue)}
                                data-testid={`admin-role-select-${a.email}`}
                                className="text-[11px] px-2 py-1 rounded border border-slate-300 bg-white text-slate-700 disabled:opacity-50"
                                aria-label={`Role for ${a.email}`}
                              >
                                {rolesList.map((r) => (
                                  <option key={r.roleId} value={r.roleId}>
                                    {formatRoleDisplayName(r.roleId, rolesMap, language)}
                                  </option>
                                ))}
                                {!rolesMap[a.role] && (
                                  <option value={a.role}>{a.role}</option>
                                )}
                              </select>

                              {!isDemoMode && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleSendPasswordResetForAdmin(a.email)}
                                  data-testid={`reset-admin-password-${a.email}`}
                                  className="flex items-center gap-1 px-2 py-1 rounded border border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100 text-[11px] font-semibold transition disabled:opacity-50"
                                  title={language === 'zh' ? '发送重置密码邮件' : 'Send Password Reset Email'}
                                >
                                  <KeyRound className="w-3 h-3" />
                                  <span>{language === 'zh' ? '重置密码' : 'Reset'}</span>
                                </button>
                              )}

                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleToggleStatus(a)}
                                data-testid={`toggle-admin-status-${a.email}`}
                                className={`flex items-center gap-1 px-2 py-1 rounded border text-[11px] font-semibold transition disabled:opacity-50 ${
                                  isDisabled
                                    ? 'border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                                    : 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100'
                                }`}
                                title={isDisabled ? 'Enable Admin' : 'Disable Admin'}
                              >
                                {isDisabled ? <UserCheck className="w-3 h-3" /> : <Ban className="w-3 h-3" />}
                                <span>{isDisabled ? 'Enable' : 'Disable'}</span>
                              </button>

                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => setPendingDelete({ id: a.id || a.email, email: a.email })}
                                data-testid={`delete-admin-btn-${a.email}`}
                                className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded transition disabled:opacity-50"
                                title="Delete Admin"
                                aria-label={`Delete ${a.email}`}
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                </div>
              </div>
                </>
              ) : (
                /* Centralized Role Permissions Management Panel (RBAC) */
                <div data-testid="role-permissions-panel" className="space-y-4">
                  <div className="bg-blue-50/70 border border-blue-200 rounded-xl p-3 text-xs text-blue-950 flex items-start justify-between gap-3">
                    <div className="space-y-0.5">
                      <div className="font-bold flex items-center gap-1.5">
                        <Shield className="w-4 h-4 text-blue-600" />
                        <span>
                          {language === 'zh'
                            ? '基于角色的集中权限管理 (RBAC)'
                            : 'Centralized Role-Based Access Control (RBAC)'}
                        </span>
                      </div>
                      <p className="text-[11px] text-blue-900/80">
                        {language === 'zh'
                          ? '在这里统一配置每个角色可访问的模块（含税率与汇率设置）。更改管理员角色或角色权限后，系统会立即自动生效。'
                          : 'Configure module permissions once per Role (including Tax & FX Settings). Assigning or changing an admin’s Role updates their permissions automatically.'}
                      </p>
                    </div>
                    <button
                      type="button"
                      data-testid="create-new-role-btn"
                      onClick={() => {
                        setIsCreatingRole((prev) => !prev);
                        setErrorMsg(null);
                      }}
                      className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-[11px] font-semibold shrink-0 transition"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>{language === 'zh' ? '新建角色' : 'New Role'}</span>
                    </button>
                  </div>

                  {/* Create New Custom Role Form */}
                  {isCreatingRole && (
                    <form
                      onSubmit={handleCreateCustomRole}
                      data-testid="create-role-form"
                      className="bg-slate-50 border border-blue-200 rounded-xl p-4 space-y-3 text-xs"
                    >
                      <div className="flex items-center justify-between">
                        <h4 className="font-bold text-slate-900">
                          {language === 'zh' ? '创建自定义角色' : 'Create New Role'}
                        </h4>
                        <button
                          type="button"
                          onClick={() => setIsCreatingRole(false)}
                          className="text-slate-400 hover:text-slate-700"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                            {language === 'zh' ? '角色名称' : 'Role Name'}
                          </label>
                          <input
                            type="text"
                            required
                            value={newRoleNameInput}
                            onChange={(e) => setNewRoleNameInput(e.target.value)}
                            placeholder="e.g. Finance Reviewer"
                            data-testid="new-role-name-input"
                            className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-300 bg-white"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                            {language === 'zh' ? '角色说明 (可选)' : 'Description (optional)'}
                          </label>
                          <input
                            type="text"
                            value={newRoleDescInput}
                            onChange={(e) => setNewRoleDescInput(e.target.value)}
                            placeholder="e.g. Payroll & Tax Settings operator"
                            data-testid="new-role-desc-input"
                            className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-300 bg-white"
                          />
                        </div>
                      </div>
                      <div className="flex items-center justify-between flex-wrap gap-2">
                        <label className="flex items-center gap-1.5 text-[11px] text-slate-700 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={newRoleReadOnlyInput}
                            onChange={(e) => setNewRoleReadOnlyInput(e.target.checked)}
                            data-testid="new-role-readonly-checkbox"
                            className="rounded border-slate-300 text-blue-600"
                          />
                          <span>
                            {language === 'zh'
                              ? '只读角色（禁止所有新增/修改/删除/发送操作）'
                              : 'Read-Only Role (blocks create/edit/delete/send actions)'}
                          </span>
                        </label>
                        <button
                          type="submit"
                          disabled={savingRole}
                          data-testid="submit-create-role-btn"
                          className="px-3.5 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white font-semibold disabled:opacity-50"
                        >
                          {savingRole
                            ? language === 'zh' ? '创建中...' : 'Creating...'
                            : language === 'zh' ? '创建角色' : 'Create Role'}
                        </button>
                      </div>
                    </form>
                  )}

                  {/* In-Modal Delete Role Confirmation Bar */}
                  {pendingDeleteRole && (
                    <div
                      data-testid="confirm-delete-role-panel"
                      className="bg-red-50 border border-red-300 rounded-xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                    >
                      <div className="text-red-900">
                        <div className="font-bold">
                          {language === 'zh' ? '确认删除该自定义角色？' : 'Delete custom role?'}
                        </div>
                        <div className="text-red-700 mt-0.5">
                          <span className="font-semibold">{pendingDeleteRole.name}</span> ({pendingDeleteRole.roleId})
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => setPendingDeleteRole(null)}
                          className="px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-700 font-semibold hover:bg-slate-50"
                        >
                          {t.cancel}
                        </button>
                        <button
                          type="button"
                          onClick={handleConfirmDeleteRole}
                          disabled={deletingRoleId === pendingDeleteRole.roleId}
                          data-testid="confirm-delete-role-btn"
                          className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white font-semibold disabled:opacity-50"
                        >
                          {deletingRoleId === pendingDeleteRole.roleId
                            ? 'Deleting...'
                            : language === 'zh' ? '确认删除' : 'Confirm Delete'}
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Role Selector Grid + Selected Role Permissions Editor */}
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
                    {/* Left: Role List */}
                    <div className="md:col-span-4 space-y-1.5">
                      <div className="text-[11px] font-bold text-slate-500 uppercase tracking-wider px-1">
                        {language === 'zh' ? '角色列表' : 'Roles'}
                      </div>
                      <div className="space-y-1.5">
                        {rolesList.map((role) => {
                          const isSelected = selectedRoleDef?.roleId === role.roleId;
                          const count = adminCountByRole[role.roleId] || 0;
                          const displayName = formatRoleDisplayName(role.roleId, rolesMap, language);
                          return (
                            <button
                              key={role.roleId}
                              type="button"
                              data-testid={`select-role-${role.roleId}`}
                              onClick={() => {
                                setSelectedRoleId(role.roleId);
                                setErrorMsg(null);
                              }}
                              className={`w-full text-left px-3 py-2.5 rounded-xl border text-xs transition ${
                                isSelected
                                  ? 'border-blue-600 bg-blue-50/90 text-blue-950 shadow-xs'
                                  : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-700'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-1.5">
                                <span className="font-bold truncate">{displayName}</span>
                                {role.roleId === 'superadmin' && (
                                  <Lock className="w-3 h-3 text-blue-600 shrink-0" />
                                )}
                              </div>
                              <div className="flex items-center justify-between text-[10px] text-slate-500 mt-1">
                                <span>
                                  {role.roleId === 'superadmin'
                                    ? language === 'zh' ? '全部权限' : 'Full Access'
                                    : `${role.permissions.length} ${language === 'zh' ? '项权限' : 'perms'}`}
                                </span>
                                <span>
                                  {count} {language === 'zh' ? '人' : count === 1 ? 'admin' : 'admins'}
                                </span>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Right: Selected Role Editor */}
                    {selectedRoleDef && (
                      <form
                        onSubmit={handleSaveRoleConfig}
                        data-testid={`role-editor-${selectedRoleDef.roleId}`}
                        className="md:col-span-8 bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3.5 text-xs"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="space-y-0.5 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-bold text-sm text-slate-900">
                                {formatRoleDisplayName(selectedRoleDef.roleId, rolesMap, language)}
                              </span>
                              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-200 text-slate-700">
                                {selectedRoleDef.roleId}
                              </span>
                              {selectedRoleDef.isReadOnly && (
                                <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">
                                  {language === 'zh' ? '只读' : 'Read-Only'}
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-slate-500">
                              {selectedRoleDef.description || (language === 'zh' ? '自定义角色权限配置' : 'Custom role permissions')}
                            </p>
                          </div>

                          {!isSystemRoleId(selectedRoleDef.roleId) && (
                            <button
                              type="button"
                              disabled={(adminCountByRole[selectedRoleDef.roleId] || 0) > 0}
                              onClick={() => setPendingDeleteRole(selectedRoleDef)}
                              data-testid={`delete-role-btn-${selectedRoleDef.roleId}`}
                              className="flex items-center gap-1 px-2 py-1 rounded border border-red-200 bg-white text-red-600 hover:bg-red-50 text-[11px] font-semibold disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
                              title={
                                (adminCountByRole[selectedRoleDef.roleId] || 0) > 0
                                  ? language === 'zh'
                                    ? '请先将该角色下的管理员切换为其他角色后再删除'
                                    : 'Reassign admins off this role before deleting'
                                  : language === 'zh' ? '删除此角色' : 'Delete Role'
                              }
                            >
                              <Trash2 className="w-3 h-3" />
                              <span>{language === 'zh' ? '删除角色' : 'Delete'}</span>
                            </button>
                          )}
                        </div>

                        {selectedRoleDef.roleId === 'superadmin' && (
                          <div className="bg-blue-100/70 border border-blue-200 text-blue-900 rounded-lg px-3 py-2 text-[11px] flex items-center gap-2">
                            <Lock className="w-3.5 h-3.5 text-blue-700 shrink-0" />
                            <span>
                              {language === 'zh'
                                ? '超级管理员永久拥有系统全部模块与角色管理权限（不可降权）。'
                                : 'Super Admin permanently retains full access to all CMS modules and role settings.'}
                            </span>
                          </div>
                        )}

                        {selectedRoleDef.roleId !== 'superadmin' && !isSystemRoleId(selectedRoleDef.roleId) && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            <div>
                              <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                                {language === 'zh' ? '角色名称' : 'Role Name'}
                              </label>
                              <input
                                type="text"
                                value={draftRoleName}
                                onChange={(e) => setDraftRoleName(e.target.value)}
                                className="w-full px-2.5 py-1 text-xs rounded-lg border border-slate-300 bg-white"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                                {language === 'zh' ? '角色说明' : 'Description'}
                              </label>
                              <input
                                type="text"
                                value={draftRoleDescription}
                                onChange={(e) => setDraftRoleDescription(e.target.value)}
                                className="w-full px-2.5 py-1 text-xs rounded-lg border border-slate-300 bg-white"
                              />
                            </div>
                          </div>
                        )}

                        <div className="space-y-2">
                          <div className="text-[11px] font-bold text-slate-700">
                            {language === 'zh' ? '模块访问与操作权限：' : 'Module Permissions:'}
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            {CMS_PERMISSIONS.map((perm) => {
                              const isSuper = selectedRoleDef.roleId === 'superadmin';
                              const isLockedOutForReadOnly =
                                !isSuper &&
                                (draftRoleReadOnly || selectedRoleDef.roleId === 'viewer') &&
                                !VIEWER_ALLOWED_PERMISSIONS.includes(perm.id);
                              const checked =
                                isSuper || (!isLockedOutForReadOnly && draftRolePermissions.includes(perm.id));

                              return (
                                <label
                                  key={perm.id}
                                  className={`flex items-start gap-2 p-2 rounded-lg border text-[11px] transition ${
                                    isSuper || isLockedOutForReadOnly
                                      ? 'bg-slate-100/80 border-slate-200 text-slate-500 cursor-not-allowed'
                                      : checked
                                      ? 'bg-white border-blue-300 text-slate-900 cursor-pointer'
                                      : 'bg-white border-slate-200 text-slate-700 cursor-pointer hover:border-slate-300'
                                  }`}
                                >
                                  <input
                                    type="checkbox"
                                    data-testid={`role-perm-${selectedRoleDef.roleId}-${perm.id}`}
                                    disabled={isSuper || isLockedOutForReadOnly || savingRole}
                                    checked={checked}
                                    onChange={(e) => {
                                      if (e.target.checked) {
                                        setDraftRolePermissions((prev) =>
                                          Array.from(new Set([...prev, perm.id]))
                                        );
                                      } else {
                                        setDraftRolePermissions((prev) =>
                                          prev.filter((p) => p !== perm.id)
                                        );
                                      }
                                    }}
                                    className="mt-0.5 rounded border-slate-300 text-blue-600"
                                  />
                                  <div className="min-w-0">
                                    <div className="font-semibold">
                                      {language === 'zh' ? perm.labelZh : perm.label}
                                    </div>
                                    <div className="text-[10px] text-slate-500 leading-snug">
                                      {language === 'zh' ? perm.descriptionZh : perm.description}
                                    </div>
                                  </div>
                                </label>
                              );
                            })}
                          </div>
                        </div>

                        {selectedRoleDef.roleId !== 'superadmin' && (
                          <div className="flex items-center justify-end pt-2 border-t border-slate-200">
                            <button
                              type="submit"
                              disabled={savingRole}
                              data-testid="save-role-permissions-btn"
                              className="px-4 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold shadow-xs transition disabled:opacity-50"
                            >
                              {savingRole
                                ? language === 'zh' ? '保存中...' : 'Saving...'
                                : language === 'zh' ? '保存角色权限' : 'Save Role Permissions'}
                            </button>
                          </div>
                        )}
                      </form>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-200 flex justify-end shrink-0">
          <button
            onClick={onClose}
            className="px-4 py-2 text-xs font-semibold text-white bg-slate-800 hover:bg-slate-900 rounded-lg transition"
          >
            {t.close}
          </button>
        </div>
      </div>
    </div>
  );
};
