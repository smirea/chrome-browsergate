export interface StorageLocation {
  area: StorageEntry['area'];
  key: string;
  path: string[];
}

export interface SessionStrategy {
  id: string;
  domains: string[];
  requestUrlPatterns: string[];
  /** Lowercase request headers that carry the credential. Defaults to `authorization`. */
  requestHeaderNames?: string[];
  storageKeyPatterns: string[];
  /**
   * The one place the site keeps its credential. It is read before any request capture, and nothing else in storage is
   * scanned, so a signed-out tab yields no credential instead of some other token-shaped value.
   */
  storageLocation?: StorageLocation;
  cookieNamePatterns: string[];
  cookieMode: 'none' | 'matching' | 'all';
  cookieFirst?: boolean;
}

export interface StorageEntry {
  area: 'local-storage' | 'session-storage';
  key: string;
  value: string;
}

export interface CookieEntry {
  name: string;
  value: string;
}

export interface HeaderCredential {
  token: string;
  tokenType: 'bearer' | 'value';
  source: 'authorization-header' | 'request-header';
}

export interface CredentialMatch {
  token: string;
  source: StorageEntry['area'] | 'cookie';
  tokenType: 'cookie' | 'value';
}

const TOKEN_KEYS = [
  '^access[_-]?token$',
  '^auth[_-]?token$',
  '^id[_-]?token$',
  '^session[_-]?token$',
  'authorization',
  'access[_-]?token',
  'bearer',
];

export const sessionStrategies: SessionStrategy[] = [
  {
    id: 'airbnb',
    domains: ['airbnb.com'],
    requestUrlPatterns: [],
    storageKeyPatterns: [],
    cookieNamePatterns: [],
    cookieMode: 'all',
    cookieFirst: true,
  },
  {
    id: 'clocktracker',
    domains: ['clocktracker.app'],
    requestUrlPatterns: [],
    storageKeyPatterns: [],
    cookieNamePatterns: [],
    cookieMode: 'all',
    cookieFirst: true,
  },
  {
    // WHOOP's cookies are analytics; the session is the bearer token the web app sends to its API.
    id: 'whoop',
    domains: ['whoop.com'],
    requestUrlPatterns: ['^https://api\\.prod\\.whoop\\.com/'],
    storageKeyPatterns: [],
    cookieNamePatterns: [],
    cookieMode: 'none',
  },
  {
    id: 'cookunity',
    domains: ['cookunity.com'],
    requestUrlPatterns: ['^https://(?:[^/]+\\.)?cookunity\\.com/(?:sdui-service|subscription-back)/'],
    storageKeyPatterns: TOKEN_KEYS,
    cookieNamePatterns: [],
    cookieMode: 'none',
  },
  {
    // Zindi's web app persists only its `cookie` reducer (redux-persist, so a JSON string inside the JSON root) and
    // sends the token from it to api.zindi.world as an `auth-token` header. It sets no session cookie.
    id: 'zindi',
    domains: ['zindi.world', 'zindi.africa'],
    requestUrlPatterns: ['^https://api\\.zindi\\.(?:world|africa)/'],
    requestHeaderNames: ['auth-token'],
    storageKeyPatterns: [],
    storageLocation: { area: 'local-storage', key: 'persist:primary', path: ['cookie', 'auth_token'] },
    cookieNamePatterns: [],
    cookieMode: 'none',
  },
];

export const defaultSessionStrategy: SessionStrategy = {
  id: 'generic',
  domains: [],
  requestUrlPatterns: ['^https?://'],
  storageKeyPatterns: TOKEN_KEYS,
  cookieNamePatterns: ['session', 'auth', 'token', 'jwt'],
  cookieMode: 'all',
};

export function strategyForUrl(url: string): SessionStrategy {
  const hostname = new URL(url).hostname;
  return (
    sessionStrategies.find(strategy =>
      strategy.domains.some(domain => hostname === domain || hostname.endsWith(`.${domain}`)),
    ) ?? defaultSessionStrategy
  );
}

export function requestMatchesStrategy(url: string, strategy: SessionStrategy): boolean {
  return strategy.requestUrlPatterns.some(pattern => new RegExp(pattern, 'i').test(url));
}

export function findHeaderCredential(
  headers: Record<string, unknown>,
  strategy: SessionStrategy,
): HeaderCredential | null {
  const names = strategy.requestHeaderNames ?? ['authorization'];
  for (const [name, value] of Object.entries(headers)) {
    const header = name.toLowerCase();
    if (!names.includes(header) || typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (!trimmed) continue;
    const source = header === 'authorization' ? 'authorization-header' : 'request-header';
    const bearer = trimmed.match(/^Bearer\s+(.+)$/i);
    return bearer
      ? { token: bearer[1].trim(), tokenType: 'bearer', source }
      : { token: trimmed, tokenType: 'value', source };
  }
  return null;
}

export function findStorageCredential(
  entries: StorageEntry[],
  strategy: SessionStrategy,
): CredentialMatch | null {
  if (strategy.storageLocation) {
    const token = credentialAtLocation(entries, strategy.storageLocation);
    return token ? { token, source: strategy.storageLocation.area, tokenType: 'value' } : null;
  }

  const patterns = strategy.storageKeyPatterns.map(pattern => new RegExp(pattern, 'i'));
  const ordered = [...entries].sort(
    (left, right) => keyRank(left.key, patterns) - keyRank(right.key, patterns),
  );

  for (const entry of ordered) {
    const keyMatches = patterns.some(pattern => pattern.test(entry.key));
    const token = credentialFromValue(entry.value, patterns, keyMatches);
    if (token) return { token, source: entry.area, tokenType: 'value' };
  }

  return null;
}

export function findCookieCredential(
  cookies: CookieEntry[],
  strategy: SessionStrategy,
): CredentialMatch | null {
  if (strategy.cookieMode === 'none') return null;
  const patterns = strategy.cookieNamePatterns.map(pattern => new RegExp(pattern, 'i'));
  const matching = cookies.find(cookie => patterns.some(pattern => pattern.test(cookie.name)));
  if (matching?.value) return { token: matching.value, source: 'cookie', tokenType: 'cookie' };
  if (strategy.cookieMode !== 'all' || cookies.length === 0) return null;
  return {
    token: cookies.map(cookie => `${cookie.name}=${cookie.value}`).join('; '),
    source: 'cookie',
    tokenType: 'cookie',
  };
}

function credentialAtLocation(entries: StorageEntry[], location: StorageLocation): string | null {
  let value: unknown = entries.find(entry => entry.area === location.area && entry.key === location.key)?.value;
  for (const segment of location.path) {
    if (typeof value === 'string') {
      try {
        value = JSON.parse(value) as unknown;
      } catch {
        return null;
      }
    }
    if (value === null || typeof value !== 'object') return null;
    value = (value as Record<string, unknown>)[segment];
  }
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function keyRank(key: string, patterns: RegExp[]): number {
  const rank = patterns.findIndex(pattern => pattern.test(key));
  return rank === -1 ? patterns.length : rank;
}

function credentialFromValue(value: string, keyPatterns: RegExp[], allowDirect: boolean): string | null {
  if (allowDirect) {
    const direct = normalizeCandidate(value);
    if (direct) return direct;
  }

  try {
    return credentialFromJson(JSON.parse(value) as unknown, keyPatterns, 0);
  } catch {
    const jwt = value.match(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
    return jwt?.[0] ?? null;
  }
}

function credentialFromJson(value: unknown, keyPatterns: RegExp[], depth: number): string | null {
  if (depth > 6 || value === null || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const token = credentialFromJson(item, keyPatterns, depth + 1);
      if (token) return token;
    }
    return null;
  }

  for (const [key, item] of Object.entries(value)) {
    if (!keyPatterns.some(pattern => pattern.test(key))) continue;
    if (typeof item === 'string') {
      const token = normalizeCandidate(item);
      if (token) return token;
    }
    const nested = credentialFromJson(item, keyPatterns, depth + 1);
    if (nested) return nested;
  }

  for (const item of Object.values(value)) {
    const nested = credentialFromJson(item, keyPatterns, depth + 1);
    if (nested) return nested;
  }
  return null;
}

function normalizeCandidate(value: string): string | null {
  let candidate = value.trim();
  if (!candidate || candidate.length > 20_000) return null;
  if (/^[{[]/.test(candidate)) return null;
  candidate = candidate.replace(/^['"]|['"]$/g, '');
  candidate = candidate.replace(/^Bearer\s+/i, '').trim();
  if (candidate.length < 16 || /\s/.test(candidate)) return null;
  return candidate;
}
