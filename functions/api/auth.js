/**
 * Cloudflare Pages Function: /api/auth
 * Verifies station credentials against server-side environment bindings
 * and issues HMAC-SHA256 signed HttpOnly, Secure, SameSite=Strict session cookies.
 *
 * Required Cloudflare Pages environment secrets:
 * - SESSION_SECRET: High-entropy secret string for HMAC-SHA256 signing
 * - PIN_ESPRESSO: PIN for 1-espresso-station
 * - PIN_TRADITIONAL: PIN for 2-traditional-station
 * - PIN_BACKBAR: PIN for 3-backbar-station
 * - PIN_MASTER: Master override PIN for all stations
 */

import {
  VALID_STATIONS,
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  getSessionCookie,
  getSessionTtlSeconds,
  isAuthorizedForStation,
  isSameOriginHeader,
  signSessionToken,
  timingSafeEqual,
  verifySessionToken
} from '../_lib/session.js';

const PIN_BINDING_MAP = {
  espresso: 'PIN_ESPRESSO',
  traditional: 'PIN_TRADITIONAL',
  backbar: 'PIN_BACKBAR',
  master: 'PIN_MASTER'
};

function jsonResponse(body, status, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
      'Pragma': 'no-cache',
      'X-Robots-Tag': 'noindex, nofollow, noarchive',
      ...extraHeaders
    }
  });
}

/**
 * GET /api/auth
 * Validates whether the caller currently holds a valid signed session cookie.
 */
export async function onRequestGet(context) {
  const { request, env = {} } = context;
  const url = new URL(request.url);
  const requestedStation = (url.searchParams.get('station') || '').toLowerCase();

  const token = getSessionCookie(request);
  const result = await verifySessionToken(token, env.SESSION_SECRET);

  if (!result.valid) {
    return jsonResponse({ authenticated: false, reason: result.reason }, 401);
  }

  if (requestedStation && VALID_STATIONS.has(requestedStation)) {
    if (!isAuthorizedForStation(result.payload, requestedStation)) {
      return jsonResponse({ authenticated: false, reason: 'station_mismatch' }, 403);
    }
  }

  return jsonResponse({
    authenticated: true,
    station: result.payload.station,
    role: result.payload.role,
    isMaster: result.payload.role === 'master',
    expiresAt: result.payload.exp
  }, 200);
}

/**
 * POST /api/auth
 * Verifies station PIN against server-side secrets and sets a signed session cookie.
 */
export async function onRequestPost(context) {
  const { request, env = {} } = context;
  const url = new URL(request.url);

  // Secondary CSRF defense: reject cross-origin or malformed Origin / Referer headers
  const originHeader = request.headers.get('origin');
  const refererHeader = request.headers.get('referer');
  if (!isSameOriginHeader(originHeader, url.origin) || !isSameOriginHeader(refererHeader, url.origin)) {
    return jsonResponse({ authenticated: false, error: 'Cross-origin request rejected' }, 403);
  }

  if (!env.SESSION_SECRET || typeof env.SESSION_SECRET !== 'string') {
    return jsonResponse({ authenticated: false, error: 'Authentication service not configured' }, 503);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ authenticated: false, error: 'Invalid JSON request body' }, 400);
  }

  const station = typeof body?.station === 'string' ? body.station.trim().toLowerCase() : '';
  const pin = typeof body?.pin === 'string' ? body.pin.trim() : '';

  if (!VALID_STATIONS.has(station) || !pin || pin.length > 32) {
    return jsonResponse({ authenticated: false, error: 'Invalid station or PIN format' }, 400);
  }

  const stationBindingName = PIN_BINDING_MAP[station];
  const expectedStationPin = stationBindingName ? env[stationBindingName] : undefined;
  const expectedMasterPin = env.PIN_MASTER;

  if (!expectedStationPin && !expectedMasterPin) {
    return jsonResponse({ authenticated: false, error: 'Station credentials not configured' }, 503);
  }

  const isMasterMatch = typeof expectedMasterPin === 'string' && expectedMasterPin.length > 0
    ? await timingSafeEqual(pin, expectedMasterPin)
    : false;

  const isStationMatch = !isMasterMatch &&
    station !== 'master' &&
    typeof expectedStationPin === 'string' &&
    expectedStationPin.length > 0
    ? await timingSafeEqual(pin, expectedStationPin)
    : false;

  if (!isMasterMatch && !isStationMatch) {
    return jsonResponse({ authenticated: false, error: 'Invalid credentials' }, 401);
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  const ttlSeconds = getSessionTtlSeconds(env);
  const payload = {
    station: isMasterMatch ? 'master' : station,
    role: isMasterMatch ? 'master' : 'station',
    iat: nowSeconds,
    exp: nowSeconds + ttlSeconds
  };

  const token = await signSessionToken(payload, env.SESSION_SECRET);
  const setCookie = buildSessionCookieHeader(token, ttlSeconds);

  return jsonResponse({
    authenticated: true,
    station: payload.station,
    role: payload.role,
    isMaster: isMasterMatch,
    expiresAt: payload.exp
  }, 200, {
    'Set-Cookie': setCookie
  });
}

/**
 * DELETE /api/auth
 * Clears the active session cookie.
 */
export async function onRequestDelete() {
  return jsonResponse({ authenticated: false }, 200, {
    'Set-Cookie': buildClearSessionCookieHeader()
  });
}
