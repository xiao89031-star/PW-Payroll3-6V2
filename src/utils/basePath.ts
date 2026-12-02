/**
 * Normalizes a Vite `base` path so both root deployments (`/`) and
 * subpath static deployments like GitHub Pages (`/PW-Payroll3-6V2/`)
 * emit valid asset URLs.
 */
export function normalizeViteBasePath(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '/';
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '/') return '/';
  if (trimmed === './' || trimmed === '.') return './';

  const withoutSlashes = trimmed.replace(/^\/+|\/+$/g, '');
  if (!withoutSlashes) return '/';
  return `/${withoutSlashes}/`;
}

/**
 * Strips a configured base subpath prefix (e.g. `/PW-Payroll3-6V2/`) from
 * `window.location.pathname` so route checks work identically on root domains
 * and GitHub Pages project subpaths.
 */
export function stripBasePath(pathname?: string | null, baseUrl?: string | null): string {
  const rawPath = (pathname || '/').trim() || '/';
  const normalizedBase = normalizeViteBasePath(baseUrl);
  if (normalizedBase === '/' || normalizedBase === './') {
    return rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
  }

  const basePrefix = normalizedBase.replace(/\/+$/, '');
  if (rawPath.toLowerCase() === basePrefix.toLowerCase()) {
    return '/';
  }
  if (rawPath.toLowerCase().startsWith(`${basePrefix.toLowerCase()}/`)) {
    const rest = rawPath.slice(basePrefix.length);
    return rest.startsWith('/') ? rest : `/${rest}`;
  }
  return rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
}
