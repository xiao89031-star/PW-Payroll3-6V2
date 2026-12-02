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
