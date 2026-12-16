/**
 * Shared authentication, cryptographic verification, session cookie signing,
 * and rate-limiting helpers for Emad Afandi Cloudflare Pages Functions.
 */

export type UserRole = 'station' | 'manager';
export type StationId = 'espresso' | 'traditional' | 'backbar';

export interface RateLimitKV {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface AuthEnv {
  SESSION_SIGNING_KEY?: string;
  MANAGER_PIN_HASH?: string;
  STATION_ESPRESSO_PIN_HASH?: string;
  STATION_TRADITIONAL_PIN_HASH?: string;
  STATION_BACKBAR_PIN_HASH?: string;
  STATION_PIN_HASH?: string;
  GOOGLE_APPS_SCRIPT_URL?: string;
  APPS_SCRIPT_SHARED_SECRET?: string;
  SESSION_TTL_SECONDS?: string;
  AUTH_RATE_LIMIT_KV?: RateLimitKV;
}

export interface SessionPayload {
  role: UserRole;
  station: StationId | null;
  iat: number;
  exp: number;
  jti: string;
}

export const SESSION_COOKIE_NAME = 'emad_session';
export const DEFAULT_STATION_TTL_SECONDS = 3600; // 1 hour
export const DEFAULT_MANAGER_TTL_SECONDS = 1800; // 30 minutes
export const MAX_LOGIN_ATTEMPTS = 5;
export const LOCKOUT_WINDOW_SECONDS = 900; // 15 minutes

const ALLOWED_STATIONS: ReadonlySet<string> = new Set(['espresso', 'traditional', 'backbar']);

interface RateLimitRecord {
  count: number;
  resetAt: number;
}

// Per-isolate fallback store when AUTH_RATE_LIMIT_KV is not bound
const memoryRateLimits = new Map<string, RateLimitRecord>();

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function isValidStation(value: unknown): value is StationId {
  return typeof value === 'string' && ALLOWED_STATIONS.has(value);
}

export function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i++) {
    const ba = i < a.length ? a[i] : 0;
    const bb = i < b.length ? b[i] : 0;
    diff |= ba ^ bb;
  }
  return diff === 0;
}

export function constantTimeEqualStrings(a: string, b: string): boolean {
  return constantTimeEqualBytes(textEncoder.encode(a), textEncoder.encode(b));
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(input: string): Uint8Array | null {
  try {
    const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function hexToBytes(hex: string): Uint8Array | null {
  if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length % 2 !== 0) {
    return null;
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.slice(i, i + 2), 16);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Generates a salted PBKDF2-SHA256 hash string for storing in Cloudflare Pages secrets.
 * Format: pbkdf2_sha256$<iterations>$<salt_hex>$<hash_hex>
 */
export async function hashPin(pin: string, iterations = 100000, saltHex?: string): Promise<string> {
  const salt = saltHex ? hexToBytes(saltHex) : crypto.getRandomValues(new Uint8Array(16));
  if (!salt || salt.length === 0) {
    throw new Error('Invalid salt');
  }
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(pin),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const derived = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt,
      iterations,
    },
    keyMaterial,
    256
  );
  return `pbkdf2_sha256$${iterations}$${bytesToHex(salt)}$${bytesToHex(new Uint8Array(derived))}`;
}

/**
 * Verifies a plaintext PIN/passcode against a salted hash stored in environment secrets.
 * Supported formats:
 *   1. pbkdf2_sha256$<iterations>$<salt_hex>$<hash_hex>
 *   2. sha256$<salt>$<hash_hex>  (SHA-256 of `${salt}:${pin}`)
 */
export async function verifyPinHash(pin: string, storedHash: string | undefined): Promise<boolean> {
  if (!pin || !storedHash || typeof storedHash !== 'string') {
    return false;
  }

  const parts = storedHash.trim().split('$');
  if (parts[0] === 'pbkdf2_sha256' && parts.length === 4) {
    const iterations = parseInt(parts[1], 10);
    const salt = hexToBytes(parts[2]);
    const expected = hexToBytes(parts[3]);
    if (!Number.isFinite(iterations) || iterations < 1000 || !salt || !expected) {
      return false;
    }

    const keyMaterial = await crypto.subtle.importKey(
      'raw',
      textEncoder.encode(pin),
      'PBKDF2',
      false,
      ['deriveBits']
    );
    const derivedBits = await crypto.subtle.deriveBits(
      {
        name: 'PBKDF2',
        hash: 'SHA-256',
        salt,
        iterations,
      },
      keyMaterial,
      expected.length * 8
    );
    return constantTimeEqualBytes(new Uint8Array(derivedBits), expected);
  }

  if (parts[0] === 'sha256' && parts.length === 3) {
    const salt = parts[1];
    const expected = hexToBytes(parts[2]);
    if (!salt || !expected) {
      return false;
    }
    const digest = await crypto.subtle.digest('SHA-256', textEncoder.encode(`${salt}:${pin}`));
    return constantTimeEqualBytes(new Uint8Array(digest), expected);
  }

  return false;
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

export async function createSessionToken(
  role: UserRole,
  station: StationId | null,
  signingKey: string,
  ttlSeconds: number
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const randomBytes = crypto.getRandomValues(new Uint8Array(12));
  const payload: SessionPayload = {
    role,
    station,
    iat: now,
    exp: now + ttlSeconds,
    jti: bytesToHex(randomBytes),
  };

  const encodedPayload = bytesToBase64Url(textEncoder.encode(JSON.stringify(payload)));
  const key = await importHmacKey(signingKey);
  const sigBuffer = await crypto.subtle.sign('HMAC', key, textEncoder.encode(encodedPayload));
  const encodedSig = bytesToBase64Url(new Uint8Array(sigBuffer));
  return `${encodedPayload}.${encodedSig}`;
}

export async function verifySessionToken(
  token: string | null | undefined,
  signingKey: string | undefined
): Promise<SessionPayload | null> {
  if (!token || !signingKey) {
    return null;
  }

  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || dotIdx !== token.lastIndexOf('.')) {
    return null;
  }

  const encodedPayload = token.slice(0, dotIdx);
  const encodedSig = token.slice(dotIdx + 1);
  const sigBytes = base64UrlToBytes(encodedSig);
  const payloadBytes = base64UrlToBytes(encodedPayload);
  if (!sigBytes || !payloadBytes) {
    return null;
  }

  const key = await importHmacKey(signingKey);
  const valid = await crypto.subtle.verify('HMAC', key, sigBytes, textEncoder.encode(encodedPayload));
  if (!valid) {
    return null;
  }

  try {
    const parsed = JSON.parse(textDecoder.decode(payloadBytes)) as Partial<SessionPayload>;
    const now = Math.floor(Date.now() / 1000);
    if (
      (parsed.role !== 'station' && parsed.role !== 'manager') ||
      typeof parsed.exp !== 'number' ||
      typeof parsed.iat !== 'number' ||
      parsed.exp <= now
    ) {
      return null;
    }
    if (parsed.station !== null && !isValidStation(parsed.station)) {
      return null;
    }
    return {
      role: parsed.role,
      station: parsed.station ?? null,
      iat: parsed.iat,
      exp: parsed.exp,
      jti: typeof parsed.jti === 'string' ? parsed.jti : '',
    };
  } catch {
    return null;
  }
}

export function parseCookie(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) {
    return null;
  }
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const eqIdx = pair.indexOf('=');
    if (eqIdx === -1) continue;
    const key = pair.slice(0, eqIdx).trim();
    if (key === name) {
      return pair.slice(eqIdx + 1).trim();
    }
  }
  return null;
}

export async function getSessionFromRequest(
  request: Request,
  env: AuthEnv | undefined
): Promise<SessionPayload | null> {
  if (!env?.SESSION_SIGNING_KEY) {
    return null;
  }
  const cookieHeader = request.headers.get('cookie');
  const rawToken = parseCookie(cookieHeader, SESSION_COOKIE_NAME);
  return verifySessionToken(rawToken, env.SESSION_SIGNING_KEY);
}

export function buildSessionCookie(token: string, maxAgeSeconds: number): string {
  return `${SESSION_COOKIE_NAME}=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}`;
}

export function buildClearSessionCookie(): string {
  return `${SESSION_COOKIE_NAME}=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0`;
}

export function getClientIp(request: Request): string {
  const cfIp = request.headers.get('cf-connecting-ip');
  if (cfIp) return cfIp.trim();
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim();
  return 'unknown';
}

export async function checkRateLimit(
  key: string,
  env: AuthEnv | undefined
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const now = Math.floor(Date.now() / 1000);
  if (env?.AUTH_RATE_LIMIT_KV) {
    const raw = await env.AUTH_RATE_LIMIT_KV.get(`rl:${key}`);
    if (raw) {
      try {
        const rec = JSON.parse(raw) as RateLimitRecord;
        if (rec.resetAt > now && rec.count >= MAX_LOGIN_ATTEMPTS) {
          return { allowed: false, retryAfterSeconds: Math.max(1, rec.resetAt - now) };
        }
      } catch {
        // Ignore corrupted KV record
      }
    }
    return { allowed: true, retryAfterSeconds: 0 };
  }

  const existing = memoryRateLimits.get(key);
  if (existing) {
    if (existing.resetAt <= now) {
      memoryRateLimits.delete(key);
      return { allowed: true, retryAfterSeconds: 0 };
    }
    if (existing.count >= MAX_LOGIN_ATTEMPTS) {
      return { allowed: false, retryAfterSeconds: Math.max(1, existing.resetAt - now) };
    }
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

export async function recordFailedAttempt(key: string, env: AuthEnv | undefined): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  if (env?.AUTH_RATE_LIMIT_KV) {
    const raw = await env.AUTH_RATE_LIMIT_KV.get(`rl:${key}`);
    let rec: RateLimitRecord = { count: 0, resetAt: now + LOCKOUT_WINDOW_SECONDS };
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as RateLimitRecord;
        if (parsed.resetAt > now) {
          rec = parsed;
        }
      } catch {
        // Reset corrupted entry
      }
    }
    rec.count += 1;
    const ttl = Math.max(60, rec.resetAt - now);
    await env.AUTH_RATE_LIMIT_KV.put(`rl:${key}`, JSON.stringify(rec), { expirationTtl: ttl });
    return;
  }

  const existing = memoryRateLimits.get(key);
  if (!existing || existing.resetAt <= now) {
    memoryRateLimits.set(key, { count: 1, resetAt: now + LOCKOUT_WINDOW_SECONDS });
  } else {
    existing.count += 1;
  }
}

export async function clearFailedAttempts(key: string, env: AuthEnv | undefined): Promise<void> {
  if (env?.AUTH_RATE_LIMIT_KV) {
    await env.AUTH_RATE_LIMIT_KV.delete(`rl:${key}`);
    return;
  }
  memoryRateLimits.delete(key);
}

export function resetMemoryRateLimitsForTest(): void {
  memoryRateLimits.clear();
}

export function jsonResponse(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex, nofollow, noarchive',
  });
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      headers.set(k, v);
    }
  }
  return new Response(JSON.stringify(body), { status, headers });
}
