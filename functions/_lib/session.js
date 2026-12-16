/**
 * Web Crypto HMAC-SHA256 Session Signing & Verification Utilities
 * Used by Cloudflare Pages Functions (_middleware.js & api/auth.js)
 */

export const SESSION_COOKIE_NAME = 'emad_session';
export const DEFAULT_SESSION_TTL_SECONDS = 900; // 15 minutes
export const VALID_STATIONS = new Set(['espresso', 'traditional', 'backbar', 'master']);

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function bytesToBase64Url(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(base64Url) {
  if (typeof base64Url !== 'string' || !/^[A-Za-z0-9_-]+$/.test(base64Url)) {
    return null;
  }
  const padded = base64Url + '='.repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = padded.replace(/-/g, '+').replace(/_/g, '/');
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

async function importHmacKey(secret, usages) {
  return crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    usages
  );
}

/**
 * Constant-time string comparison via SHA-256 digest XOR.
 */
export async function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') {
    return false;
  }
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest('SHA-256', textEncoder.encode(a)),
    crypto.subtle.digest('SHA-256', textEncoder.encode(b))
  ]);
  const bytesA = new Uint8Array(hashA);
  const bytesB = new Uint8Array(hashB);
  let diff = 0;
  for (let i = 0; i < bytesA.length; i++) {
    diff |= bytesA[i] ^ bytesB[i];
  }
  return diff === 0;
}

/**
 * Resolve session TTL in seconds from environment bindings with sane bounds.
 */
export function getSessionTtlSeconds(env) {
  const raw = env && env.SESSION_TTL_SECONDS;
  const parsed = Number.parseInt(raw, 10);
  if (Number.isFinite(parsed) && parsed >= 60 && parsed <= 86400) {
    return parsed;
  }
  return DEFAULT_SESSION_TTL_SECONDS;
}

/**
 * Sign a session payload using HMAC-SHA256.
 * Token format: <base64url(jsonPayload)>.<base64url(hmacSha256)>
 */
export async function signSessionToken(payload, secret) {
  if (!secret || typeof secret !== 'string') {
    throw new Error('SESSION_SECRET is required to sign session tokens');
  }
  const payloadBytes = textEncoder.encode(JSON.stringify(payload));
  const encodedPayload = bytesToBase64Url(payloadBytes);
  const key = await importHmacKey(secret, ['sign']);
  const signatureBuffer = await crypto.subtle.sign(
    'HMAC',
    key,
    textEncoder.encode(encodedPayload)
  );
  const encodedSignature = bytesToBase64Url(new Uint8Array(signatureBuffer));
  return `${encodedPayload}.${encodedSignature}`;
}

/**
 * Verify a signed session token's HMAC-SHA256 signature and expiration.
 * Returns { valid: true, payload } or { valid: false, reason }.
 */
export async function verifySessionToken(token, secret, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (!secret || typeof secret !== 'string') {
    return { valid: false, reason: 'missing_secret' };
  }
  if (!token || typeof token !== 'string') {
    return { valid: false, reason: 'missing_token' };
  }

  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { valid: false, reason: 'malformed_token' };
  }

  const [encodedPayload, encodedSignature] = parts;
  const signatureBytes = base64UrlToBytes(encodedSignature);
  if (!signatureBytes || signatureBytes.length !== 32) {
    return { valid: false, reason: 'malformed_signature' };
  }

  let isSignatureValid = false;
  try {
    const key = await importHmacKey(secret, ['verify']);
    isSignatureValid = await crypto.subtle.verify(
      'HMAC',
      key,
      signatureBytes,
      textEncoder.encode(encodedPayload)
    );
  } catch {
    return { valid: false, reason: 'verification_error' };
  }

  if (!isSignatureValid) {
    return { valid: false, reason: 'invalid_signature' };
  }

  const payloadBytes = base64UrlToBytes(encodedPayload);
  if (!payloadBytes) {
    return { valid: false, reason: 'malformed_payload' };
  }

  let payload;
  try {
    payload = JSON.parse(textDecoder.decode(payloadBytes));
  } catch {
    return { valid: false, reason: 'invalid_json' };
  }

  if (
    !payload ||
    typeof payload !== 'object' ||
    typeof payload.station !== 'string' ||
    !VALID_STATIONS.has(payload.station) ||
    typeof payload.exp !== 'number' ||
    !Number.isFinite(payload.exp)
  ) {
    return { valid: false, reason: 'invalid_claims' };
  }

  if (payload.exp <= nowSeconds) {
    return { valid: false, reason: 'expired' };
  }

  if (typeof payload.iat === 'number' && payload.iat > nowSeconds + 60) {
    return { valid: false, reason: 'not_yet_valid' };
  }

  return { valid: true, payload };
}

/**
 * Parse Cookie header into a key/value map.
 */
export function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') {
    return cookies;
  }
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const eqIndex = pair.indexOf('=');
    if (eqIndex <= 0) continue;
    const name = pair.slice(0, eqIndex).trim();
    const value = pair.slice(eqIndex + 1).trim();
    if (name) {
      cookies[name] = value;
    }
  }
  return cookies;
}

/**
 * Extract the signed session cookie value from a Request.
 */
export function getSessionCookie(request) {
  const cookieHeader = request.headers.get('cookie');
  const cookies = parseCookies(cookieHeader);
  return cookies[SESSION_COOKIE_NAME] || null;
}

/**
 * Build Set-Cookie header for an authenticated session.
 */
export function buildSessionCookieHeader(token, maxAgeSeconds) {
  return `${SESSION_COOKIE_NAME}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAgeSeconds}`;
}

/**
 * Build Set-Cookie header that immediately clears the session cookie.
 */
export function buildClearSessionCookieHeader() {
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
}

/**
 * Safely check that a header URL (Referer or Origin) matches the request's origin.
 * Returns { valid: true } if header is absent or matches url.origin;
 * returns { valid: false } if header is malformed or cross-origin.
 */
export function isSameOriginHeader(headerValue, expectedOrigin) {
  if (!headerValue) {
    return true;
  }
  try {
    const parsed = new URL(headerValue);
    return parsed.origin === expectedOrigin;
  } catch {
    return false;
  }
}

/**
 * Determine which station a recipe JSON pathname belongs to, or null if shared/unknown.
 */
export function detectRecipePathStation(pathname) {
  const lower = pathname.toLowerCase();
  if (lower.includes('espresso') || lower.includes('1-espresso')) return 'espresso';
  if (lower.includes('traditional') || lower.includes('2-traditional')) return 'traditional';
  if (lower.includes('backbar') || lower.includes('3-backbar')) return 'backbar';
  return null;
}

/**
 * Check if a verified session payload is authorized for a given station.
 */
export function isAuthorizedForStation(payload, requiredStation) {
  if (!payload) return false;
  if (payload.role === 'master' || payload.station === 'master') return true;
  if (!requiredStation) return true;
  return payload.station === requiredStation;
}
