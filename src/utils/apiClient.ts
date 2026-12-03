/**
 * Resolves backend API URLs cleanly.
 * Uses relative `/api/...` when frontend & Express run on the same origin,
 * or prefixes `VITE_API_BASE_URL` when the SPA is hosted separately on Firebase Hosting.
 */
export function getApiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const rawBase =
    typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_API_BASE_URL
      ? String((import.meta as any).env.VITE_API_BASE_URL).trim()
      : '';
  if (!rawBase) return normalizedPath;
  return `${rawBase.replace(/\/+$/, '')}${normalizedPath}`;
}

/**
 * Builds HTTP headers carrying the Firebase ID token in both `Authorization`
 * and `X-Firebase-Id-Token` so reverse proxies that strip or overwrite `Authorization`
 * (such as Cloud Run / AI Studio auth-bridge proxies) still forward the Firebase token intact.
 */
export function buildAdminAuthHeaders(
  idToken?: string | null,
  extraHeaders?: Record<string, string>
): Record<string, string> {
  const headers: Record<string, string> = { ...(extraHeaders || {}) };
  const cleanToken = typeof idToken === 'string' ? idToken.trim() : '';
  if (cleanToken) {
    headers.Authorization = `Bearer ${cleanToken}`;
    headers['X-Firebase-Id-Token'] = cleanToken;
  }
  return headers;
}
