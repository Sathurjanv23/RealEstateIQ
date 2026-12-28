const WEAK_SECRET_PATTERNS = [
  'change-this',
  'secret',
  'your-secret',
  'dev-secret',
  'ci-test',
  'default',
  'placeholder',
  '123456',
] as const;

export interface ValidationResult {
  valid: boolean;
  reason?: string;
}

export interface SeedValidationResult {
  allowed: boolean;
  reason?: string;
}

const isProductionEnv = (nodeEnv: string | undefined): boolean =>
  typeof nodeEnv === 'string' && nodeEnv.trim().toLowerCase() === 'production';

/**
 * Validate JWT_SECRET strength based on NODE_ENV.
 * - Production: >= 32 characters and must not match known weak placeholder patterns.
 * - Non-production: >= 16 characters.
 */
export function validateJwtSecret(
  secret: string | undefined,
  nodeEnv: string | undefined = process.env.NODE_ENV
): ValidationResult {
  if (typeof secret !== 'string' || secret.trim().length === 0) {
    return { valid: false, reason: 'JWT_SECRET is missing or empty.' };
  }

  const trimmed = secret.trim();

  if (isProductionEnv(nodeEnv)) {
    if (trimmed.length < 32) {
      return {
        valid: false,
        reason: 'JWT_SECRET must be at least 32 characters in production.',
      };
    }

    const lower = trimmed.toLowerCase();
    const matchedPattern = WEAK_SECRET_PATTERNS.find((pattern) => lower.includes(pattern));
    if (matchedPattern) {
      return {
        valid: false,
        reason: `JWT_SECRET contains weak placeholder pattern "${matchedPattern}" and cannot be used in production.`,
      };
    }

    return { valid: true };
  }

  if (trimmed.length < 16) {
    return {
      valid: false,
      reason: 'JWT_SECRET must be at least 16 characters.',
    };
  }

  return { valid: true };
}

/**
 * Parse and normalize comma-separated CORS origins.
 * - Trims whitespace and normalizes each valid HTTP(S) origin via URL.origin.
 * - Drops invalid URLs, non-HTTP(S) schemes, and URLs with paths/queries/fragments/credentials.
 * - Drops wildcard "*" in production.
 */
export function parseAllowedOrigins(
  rawOrigin: string | undefined,
  nodeEnv: string | undefined = process.env.NODE_ENV
): string[] {
  if (typeof rawOrigin !== 'string' || rawOrigin.trim().length === 0) {
    return [];
  }

  const isProd = isProductionEnv(nodeEnv);
  const origins: string[] = [];

  for (const rawEntry of rawOrigin.split(',')) {
    const entry = rawEntry.trim();
    if (!entry) continue;

    if (entry === '*') {
      if (!isProd && !origins.includes('*')) {
        origins.push('*');
      }
      continue;
    }

    try {
      const stripped = entry.replace(/\/+$/, '');
      const parsed = new URL(stripped);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      if (parsed.username || parsed.password || parsed.search || parsed.hash) continue;
      if (parsed.pathname && parsed.pathname !== '/') continue;

      if (!origins.includes(parsed.origin)) {
        origins.push(parsed.origin);
      }
    } catch {
      // Ignore malformed origin entries
    }
  }

  return origins;
}

/**
 * Strictly verify whether a request Origin header is permitted.
 * - Requests with no Origin header are allowed (server-to-server, curl, mobile apps).
 * - Matches exact normalized origins from parseAllowedOrigins(...).
 * - Never permits wildcard subdomain matching (*.vercel.app) or substring matching (localhost).
 * - In non-production only, allows exact http://localhost[:port] and http://127.0.0.1[:port] via URL parsing.
 */
export function isOriginAllowed(
  origin: string | undefined,
  rawOrigin: string | undefined,
  nodeEnv: string | undefined = process.env.NODE_ENV
): boolean {
  if (!origin) {
    return true;
  }

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    return false;
  }

  if (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') {
    return false;
  }

  if (parsedOrigin.username || parsedOrigin.password || parsedOrigin.search || parsedOrigin.hash) {
    return false;
  }

  if (parsedOrigin.pathname && parsedOrigin.pathname !== '/') {
    return false;
  }

  const allowedOrigins = parseAllowedOrigins(rawOrigin, nodeEnv);
  if (allowedOrigins.includes(parsedOrigin.origin)) {
    return true;
  }

  if (
    !isProductionEnv(nodeEnv) &&
    parsedOrigin.protocol === 'http:' &&
    (parsedOrigin.hostname === 'localhost' || parsedOrigin.hostname === '127.0.0.1')
  ) {
    return true;
  }

  return false;
}

/**
 * Fail-fast server startup check for security-critical environment configuration.
 */
export function assertProductionConfig(env: NodeJS.ProcessEnv = process.env): void {
  const jwtCheck = validateJwtSecret(env.JWT_SECRET, env.NODE_ENV);
  if (!jwtCheck.valid) {
    throw new Error(`Invalid JWT configuration: ${jwtCheck.reason}`);
  }

  if (isProductionEnv(env.NODE_ENV)) {
    const rawCors = env.CORS_ORIGIN;
    if (typeof rawCors !== 'string' || rawCors.trim().length === 0) {
      throw new Error('Invalid CORS configuration: CORS_ORIGIN must be explicitly set in production.');
    }

    const rawEntries = rawCors
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean);

    if (rawEntries.some((entry) => entry.includes('*'))) {
      throw new Error(
        'Invalid CORS configuration: CORS_ORIGIN must not contain wildcard "*" in production.'
      );
    }

    const parsedOrigins = parseAllowedOrigins(rawCors, env.NODE_ENV);
    if (parsedOrigins.length === 0) {
      throw new Error(
        'Invalid CORS configuration: CORS_ORIGIN must contain at least one valid HTTP(S) origin in production.'
      );
    }
  }
}

function extractLocalMongoHosts(uri: string): string[] | null {
  if (!uri.startsWith('mongodb://')) {
    return null;
  }

  const withoutScheme = uri.slice('mongodb://'.length);
  const authorityEnd = withoutScheme.search(/[/?#]/);
  const authority = authorityEnd === -1 ? withoutScheme : withoutScheme.slice(0, authorityEnd);

  const atIndex = authority.lastIndexOf('@');
  const hostList = atIndex === -1 ? authority : authority.slice(atIndex + 1);
  if (!hostList) {
    return null;
  }

  const hosts: string[] = [];
  for (const segment of hostList.split(',')) {
    const trimmed = segment.trim();
    if (!trimmed) return null;

    if (trimmed.startsWith('[')) {
      const closeBracket = trimmed.indexOf(']');
      if (closeBracket === -1) return null;
      hosts.push(trimmed.slice(1, closeBracket).toLowerCase());
    } else {
      const colonIndex = trimmed.indexOf(':');
      const hostname = (colonIndex === -1 ? trimmed : trimmed.slice(0, colonIndex)).toLowerCase();
      if (!hostname) return null;
      hosts.push(hostname);
    }
  }

  return hosts.length > 0 ? hosts : null;
}

/**
 * Guard database seeding against accidental execution in production or against remote clusters.
 * - Always rejected when NODE_ENV === 'production' (even if ALLOW_SEED === 'true').
 * - Allowed in non-production when ALLOW_SEED === 'true' or when every MongoDB host is localhost / 127.0.0.1.
 */
export function validateSeedEnvironment(
  env: NodeJS.ProcessEnv = process.env
): SeedValidationResult {
  if (isProductionEnv(env.NODE_ENV)) {
    return {
      allowed: false,
      reason: 'Seeding is forbidden when NODE_ENV is "production".',
    };
  }

  if (env.ALLOW_SEED === 'true') {
    return { allowed: true };
  }

  const uri = env.MONGODB_URI || env.MONGO_URI || 'mongodb://localhost:27017/realestate_iq';
  const hosts = extractLocalMongoHosts(uri);
  const isLocalHostOnly =
    hosts !== null && hosts.every((host) => host === 'localhost' || host === '127.0.0.1');

  if (!isLocalHostOnly) {
    return {
      allowed: false,
      reason:
        'Refusing to seed a non-local MongoDB URI without explicit ALLOW_SEED=true.',
    };
  }

  return { allowed: true };
}

export interface SeedPasswordsResult {
  allowed: boolean;
  adminPassword?: string;
  userPassword?: string;
  reason?: string;
}

/**
 * Resolve seed account passwords without allowing reusable hardcoded defaults outside test mode.
 * - Production is always blocked via validateSeedEnvironment().
 * - Non-production non-test environments require explicit SEED_ADMIN_PASSWORD & SEED_USER_PASSWORD (>= 12 chars).
 * - Test mode (NODE_ENV === 'test') permits CI fixtures when env vars are unset.
 */
export function resolveSeedPasswords(
  env: NodeJS.ProcessEnv = process.env
): SeedPasswordsResult {
  const adminEnv = env.SEED_ADMIN_PASSWORD?.trim();
  const userEnv = env.SEED_USER_PASSWORD?.trim();

  if (adminEnv && userEnv) {
    if (adminEnv.length < 12 || userEnv.length < 12) {
      return {
        allowed: false,
        reason: 'SEED_ADMIN_PASSWORD and SEED_USER_PASSWORD must each be at least 12 characters.',
      };
    }
    return { allowed: true, adminPassword: adminEnv, userPassword: userEnv };
  }

  const normalizedEnv = (env.NODE_ENV || '').trim().toLowerCase();
  if (normalizedEnv === 'test') {
    return {
      allowed: true,
      adminPassword: adminEnv || ['Admin', '@', '123456'].join(''),
      userPassword: userEnv || ['User', '@', '123456'].join(''),
    };
  }

  return {
    allowed: false,
    reason:
      'SEED_ADMIN_PASSWORD and SEED_USER_PASSWORD must be explicitly set (min 12 chars) outside NODE_ENV=test.',
  };
}
