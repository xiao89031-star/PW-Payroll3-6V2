export interface ResolveCmsUrlParams {
  publicCmsUrlEnv?: string | null;
  sharedAppUrlEnv?: string | null;
  appUrlEnv?: string | null;
  requestProtocol?: string | null;
  requestHost?: string | null;
}

export interface CmsAccessUrlResult {
  available: boolean;
  url: string | null;
  source: 'public_env' | 'shared_env' | 'request_host' | 'unavailable';
  message?: string;
}

export const DEFAULT_LOGIN_SLUG = 'pwpayroll';

const PLACEHOLDER_VALUES = new Set(['', 'MY_APP_URL', 'undefined', 'null']);

function normalizeHttpOrigin(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed || PLACEHOLDER_VALUES.has(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Normalizes a public HTTP(S) URL while preserving any intentional custom path
 * (e.g. a short-link alias such as https://tinyurl.com/pwpayroll), stripping
 * trailing slashes and legacy /login suffixes.
 */
function normalizePublicUrl(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed || PLACEHOLDER_VALUES.has(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    if (!cleanPath || cleanPath === '/' || cleanPath.toLowerCase() === '/login') {
      return parsed.origin;
    }
    if (
      cleanPath.toLowerCase() === `/${DEFAULT_LOGIN_SLUG}` &&
      hostnameContainsLoginSlug(parsed.hostname)
    ) {
      return parsed.origin;
    }
    return `${parsed.origin}${cleanPath}`;
  } catch {
    return null;
  }
}

function hostnameContainsLoginSlug(hostname: string): boolean {
  return hostname.toLowerCase().includes(DEFAULT_LOGIN_SLUG);
}

/**
 * Returns true if the URL pathname is a recognized CMS admin login route
 * (`/pwpayroll` or legacy `/login`).
 */
export function isAdminLoginPath(pathname?: string | null): boolean {
  if (!pathname) return false;
  const normalized = pathname.trim().replace(/\/+$/, '').toLowerCase();
  return normalized === `/${DEFAULT_LOGIN_SLUG}` || normalized === '/login';
}

export function isLocalHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '0.0.0.0' ||
    lower === '::1' ||
    lower.endsWith('.local')
  );
}

/**
 * Detects Google AI Studio private dev-preview / auth-bridge hostnames that return
 * 403 (aistudio.google.com/applet-auth-bridge) when opened by other admins.
 */
export function isPrivateAiStudioDevOrAuthBridgeHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return (
    lower === 'aistudio.google.com' ||
    lower.endsWith('.aistudio.google.com') ||
    lower.endsWith('.corp.google.com') ||
    /^ais-dev-[a-z0-9-]+\.run\.app$/i.test(lower) ||
    /^ais-dev-[a-z0-9-]+\.[a-z0-9-]+\.run\.app$/i.test(lower)
  );
}

/**
 * Detects public AI Studio Share URLs (`https://ai.studio/apps/<id>` or
 * `https://aistudio.google.com/apps/<id>`), which require no Cloud Run billing.
 */
export function isPublicAiStudioShareUrl(rawUrl?: string | null): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.toLowerCase();
    const pathname = parsed.pathname.toLowerCase();
    return (
      (host === 'ai.studio' || host === 'aistudio.google.com') &&
      /^\/apps\/[a-z0-9-]+/i.test(pathname)
    );
  } catch {
    return false;
  }
}

function isShareablePublicOrigin(originUrl: string | null): originUrl is string {
  if (!originUrl) return false;
  if (isPublicAiStudioShareUrl(originUrl)) return true;
  try {
    const { hostname } = new URL(originUrl);
    return !isLocalHostname(hostname) && !isPrivateAiStudioDevOrAuthBridgeHost(hostname);
  } catch {
    return false;
  }
}

/**
 * Resolves the independent public CMS Access URL for sharing with authorized HR Admins.
 * Rejects localhost and Google AI Studio private dev/auth-bridge URLs (ais-dev-*.run.app / aistudio.google.com)
 * so external admins never receive a URL that fails with Google 403.
 */
export function resolveCmsAccessUrl(params: ResolveCmsUrlParams): CmsAccessUrlResult {
  const publicEnvUrl = normalizePublicUrl(params.publicCmsUrlEnv);
  const sharedUrl = normalizeHttpOrigin(params.sharedAppUrlEnv);
  const appUrl = normalizeHttpOrigin(params.appUrlEnv);

  // 1. Explicit public deployment URL (e.g., Firebase Hosting https://pwpayroll.web.app, custom domain, or short URL)
  if (isShareablePublicOrigin(publicEnvUrl)) {
    return {
      available: true,
      url: publicEnvUrl,
      source: 'public_env',
    };
  }

  // 2. Live public request host (when accessed via Firebase Hosting, Cloud Run public URL, or custom domain)
  const cleanHost = (params.requestHost || '').split(',')[0].trim();
  if (cleanHost) {
    const rawProto = (params.requestProtocol || 'https').split(',')[0].trim().toLowerCase();
    const proto = rawProto === 'http' || rawProto === 'https' ? rawProto : 'https';
    const candidate = normalizeHttpOrigin(`${proto}://${cleanHost}`);
    if (isShareablePublicOrigin(candidate)) {
      return {
        available: true,
        url: candidate,
        source: 'request_host',
      };
    }
  }

  // 3. Verified public shared URL (non-dev-preview)
  if (isShareablePublicOrigin(sharedUrl)) {
    return {
      available: true,
      url: sharedUrl,
      source: 'shared_env',
    };
  }

  // 4. Only treat APP_URL as public if it is NOT localhost and NOT an AI Studio ais-dev-* auth-bridge URL
  if (isShareablePublicOrigin(appUrl)) {
    return {
      available: true,
      url: appUrl,
      source: 'shared_env',
    };
  }

  return {
    available: false,
    url: null,
    source: 'unavailable',
    message:
      'CMS is not deployed to an independent public URL yet. Private AI Studio preview links (ais-dev / applet-auth-bridge) require project owner access and cause 403 errors for other admins.',
  };
}

/**
 * Formats the shortest clean admin login URL from a public CMS URL:
 * - If the hostname already contains `pwpayroll` (e.g. https://pwpayroll.web.app), returns the bare origin with no redundant suffix.
 * - If a custom non-login path is provided (e.g. a short link https://tinyurl.com/pwpayroll), preserves that exact path.
 * - Otherwise appends `/pwpayroll` (`<origin>/pwpayroll`).
 */
export function buildAdminLoginUrl(urlInput: string): string {
  const clean = normalizePublicUrl(urlInput);
  if (!clean) return '';
  try {
    const parsed = new URL(clean);
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    if (cleanPath && cleanPath !== '/') {
      return `${parsed.origin}${cleanPath}`;
    }
    if (hostnameContainsLoginSlug(parsed.hostname)) {
      return parsed.origin;
    }
    return `${parsed.origin}/${DEFAULT_LOGIN_SLUG}`;
  } catch {
    return '';
  }
}

/**
 * Derives the AI Studio Shared App URL (`ais-pre-...run.app`) from an `ais-dev-...run.app`
 * development preview URL or host, if applicable. Returns null for non-ais-dev hosts.
 */
export function deriveSharedAiStudioUrl(urlOrHost?: string | null): string | null {
  if (!urlOrHost || typeof urlOrHost !== 'string') return null;
  const trimmed = urlOrHost.trim();
  if (!trimmed) return null;
  try {
    const parsed = trimmed.includes('://') ? new URL(trimmed) : new URL(`https://${trimmed}`);
    if (/^ais-dev-([a-z0-9-]+(?:\.[a-z0-9-]+)*\.run\.app)$/i.test(parsed.hostname)) {
      const sharedHost = parsed.hostname.replace(/^ais-dev-/i, 'ais-pre-');
      return `https://${sharedHost}`;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Validates a Super Admin-provided public CMS URL (e.g. custom short domain https://pwpayroll.web.app,
 * Cloud Run URL, Firebase Hosting URL, Shared App URL, or short link such as https://tinyurl.com/pwpayroll).
 * Rejects localhost and private ais-dev/aistudio hosts.
 */
export function validatePublicCmsUrlInput(rawInput?: string | null): {
  valid: boolean;
  normalizedOrigin: string | null;
  normalizedUrl: string | null;
  error?: string;
} {
  const trimmed = (rawInput || '').trim();
  if (!trimmed) {
    return { valid: true, normalizedOrigin: null, normalizedUrl: null };
  }

  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  const origin = normalizeHttpOrigin(withScheme);
  const fullNormalized = normalizePublicUrl(withScheme);
  if (!origin || !fullNormalized) {
    return {
      valid: false,
      normalizedOrigin: null,
      normalizedUrl: null,
      error: 'Please enter a valid URL starting with https:// (e.g. https://pwpayroll.web.app).',
    };
  }

  const { hostname } = new URL(origin);
  if (isLocalHostname(hostname)) {
    return {
      valid: false,
      normalizedOrigin: null,
      normalizedUrl: null,
      error: 'Localhost URLs cannot be accessed by other admins.',
    };
  }
  if (!isPublicAiStudioShareUrl(fullNormalized) && isPrivateAiStudioDevOrAuthBridgeHost(hostname)) {
    return {
      valid: false,
      normalizedOrigin: null,
      normalizedUrl: null,
      error:
        'Private AI Studio dev URLs (ais-dev / aistudio.google.com) cause 403 errors for other admins. Use your public AI Studio Share link (https://ai.studio/apps/...), deployed domain, or Firebase Hosting URL.',
    };
  }

  return { valid: true, normalizedOrigin: origin, normalizedUrl: fullNormalized };
}

export type CmsUrlProbeStatus =
  | 'live'
  | 'live_redirect'
  | 'site_not_found'
  | 'auth_redirect'
  | 'unreachable';

export interface CmsUrlProbeResult {
  reachable: boolean;
  status: CmsUrlProbeStatus;
  httpStatus?: number;
  redirectLocation?: string;
  reason?: string;
}

/**
 * Classifies an HTTP probe response for a candidate CMS login URL so dead Firebase Hosting
 * sites (`404 Site Not Found`) and private AI Studio auth redirects (`/__cookie_check`,
 * `aistudio.google.com`) are caught before being shared with other admins.
 */
export function classifyCmsUrlProbeResult(params: {
  httpStatus?: number | null;
  location?: string | null;
  bodySnippet?: string | null;
  networkError?: string | null;
}): CmsUrlProbeResult {
  if (params.networkError) {
    return {
      reachable: false,
      status: 'unreachable',
      reason: params.networkError,
    };
  }

  const httpStatus = typeof params.httpStatus === 'number' ? params.httpStatus : 0;
  const location = (params.location || '').trim();
  const body = (params.bodySnippet || '').toLowerCase();

  // Detect private auth / AI Studio login redirect (allow public AI Studio /apps/<id> share links)
  if (httpStatus >= 300 && httpStatus < 400) {
    if (isPublicAiStudioShareUrl(location)) {
      return {
        reachable: true,
        status: 'live_redirect',
        httpStatus,
        redirectLocation: location,
      };
    }

    const locLower = location.toLowerCase();
    const isPrivateAuthRedirect =
      !location ||
      locLower.includes('__cookie_check') ||
      locLower.includes('aistudio.google.com') ||
      locLower.includes('accounts.google.com') ||
      locLower.includes('applet-auth-bridge');

    if (isPrivateAuthRedirect) {
      return {
        reachable: false,
        status: 'auth_redirect',
        httpStatus,
        redirectLocation: location || undefined,
        reason: 'URL redirects to Google / AI Studio private authentication and cannot be opened in other browsers.',
      };
    }

    // Check if redirect target points to a private ais-dev host
    try {
      const targetUrl = new URL(location);
      if (isLocalHostname(targetUrl.hostname) || isPrivateAiStudioDevOrAuthBridgeHost(targetUrl.hostname)) {
        return {
          reachable: false,
          status: 'auth_redirect',
          httpStatus,
          redirectLocation: location,
          reason: 'Short link redirects to a private ais-dev / localhost URL that blocks other browsers.',
        };
      }
    } catch {
      // Relative non-auth redirect (e.g. / -> /pwpayroll) is acceptable
    }

    return {
      reachable: true,
      status: 'live_redirect',
      httpStatus,
      redirectLocation: location,
    };
  }

  // Detect Firebase Hosting "Site Not Found" or Cloud Run 404
  const looksLikeSiteNotFound =
    httpStatus === 404 ||
    body.includes('site not found') ||
    body.includes("you haven't deployed an app yet") ||
    body.includes('404 page not found');

  if (looksLikeSiteNotFound) {
    return {
      reachable: false,
      status: 'site_not_found',
      httpStatus: httpStatus || 404,
      reason: 'Site Not Found (404): This domain has not been deployed yet.',
    };
  }

  if (httpStatus >= 200 && httpStatus < 300) {
    return {
      reachable: true,
      status: 'live',
      httpStatus,
    };
  }

  return {
    reachable: false,
    status: 'unreachable',
    httpStatus: httpStatus || undefined,
    reason: httpStatus ? `HTTP ${httpStatus}` : 'Unable to reach URL',
  };
}
