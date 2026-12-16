import {
  type AuthEnv,
  type StationId,
  type UserRole,
  DEFAULT_MANAGER_TTL_SECONDS,
  DEFAULT_STATION_TTL_SECONDS,
  buildSessionCookie,
  checkRateLimit,
  clearFailedAttempts,
  createSessionToken,
  getClientIp,
  getSessionFromRequest,
  isValidStation,
  jsonResponse,
  recordFailedAttempt,
  verifyPinHash,
} from '../../_lib/auth.ts';

interface PagesContext {
  request: Request;
  env: AuthEnv;
}

function getStationPinHash(env: AuthEnv, station: StationId): string | undefined {
  switch (station) {
    case 'espresso':
      return env.STATION_ESPRESSO_PIN_HASH || env.STATION_PIN_HASH;
    case 'traditional':
      return env.STATION_TRADITIONAL_PIN_HASH || env.STATION_PIN_HASH;
    case 'backbar':
      return env.STATION_BACKBAR_PIN_HASH || env.STATION_PIN_HASH;
  }
}

function resolveSessionTtl(env: AuthEnv, role: UserRole): number {
  const configured = env.SESSION_TTL_SECONDS ? parseInt(env.SESSION_TTL_SECONDS, 10) : NaN;
  if (Number.isFinite(configured) && configured >= 60 && configured <= 86400) {
    return configured;
  }
  return role === 'manager' ? DEFAULT_MANAGER_TTL_SECONDS : DEFAULT_STATION_TTL_SECONDS;
}

/**
 * GET /api/auth/login
 * Returns current authenticated session status based on the signed HttpOnly cookie.
 */
export async function onRequestGet(context: PagesContext): Promise<Response> {
  const { request, env } = context;
  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return jsonResponse({ authenticated: false }, 401);
  }
  return jsonResponse({
    authenticated: true,
    role: session.role,
    station: session.station,
    exp: session.exp,
  });
}

/**
 * POST /api/auth/login
 * Validates a station or manager PIN against salted server-side hashes,
 * enforces rate limiting, and sets an HMAC-SHA256 signed HttpOnly session cookie.
 */
export async function onRequestPost(context: PagesContext): Promise<Response> {
  const { request, env } = context;

  if (!env?.SESSION_SIGNING_KEY) {
    return jsonResponse({ status: 'error', message: 'Authentication service is not configured' }, 503);
  }

  let body: { pin?: unknown; scope?: unknown; station?: unknown };
  try {
    body = (await request.json()) as { pin?: unknown; scope?: unknown; station?: unknown };
  } catch {
    return jsonResponse({ status: 'error', message: 'Invalid JSON request body' }, 400);
  }

  const pin = typeof body?.pin === 'string' ? body.pin.trim() : '';
  const requestedScope = body?.scope === 'manager' ? 'manager' : 'station';
  const requestedStation: StationId | null = isValidStation(body?.station) ? body.station : null;

  if (!pin || pin.length > 64) {
    return jsonResponse({ status: 'error', message: 'Invalid credentials' }, 400);
  }

  if (requestedScope === 'station' && !requestedStation) {
    return jsonResponse({ status: 'error', message: 'Valid station identifier is required' }, 400);
  }

  const clientIp = getClientIp(request);
  const rateKey = `${clientIp}:${requestedScope}:${requestedStation ?? 'manager'}`;
  const rateStatus = await checkRateLimit(rateKey, env);
  if (!rateStatus.allowed) {
    return jsonResponse(
      {
        status: 'error',
        message: 'Too many failed attempts. Please try again later.',
        retryAfter: rateStatus.retryAfterSeconds,
      },
      429,
      { 'Retry-After': String(rateStatus.retryAfterSeconds) }
    );
  }

  let authenticatedRole: UserRole | null = null;
  let authenticatedStation: StationId | null = null;

  if (requestedScope === 'manager') {
    if (!env.MANAGER_PIN_HASH) {
      return jsonResponse({ status: 'error', message: 'Manager credentials are not configured' }, 503);
    }
    const isManager = await verifyPinHash(pin, env.MANAGER_PIN_HASH);
    if (isManager) {
      authenticatedRole = 'manager';
      authenticatedStation = null;
    }
  } else {
    const stationHash = requestedStation ? getStationPinHash(env, requestedStation) : undefined;
    if (!stationHash && !env.MANAGER_PIN_HASH) {
      return jsonResponse({ status: 'error', message: 'Station credentials are not configured' }, 503);
    }
    const [isStation, isManager] = await Promise.all([
      verifyPinHash(pin, stationHash),
      verifyPinHash(pin, env.MANAGER_PIN_HASH),
    ]);
    if (isManager) {
      authenticatedRole = 'manager';
      authenticatedStation = requestedStation;
    } else if (isStation) {
      authenticatedRole = 'station';
      authenticatedStation = requestedStation;
    }
  }

  if (!authenticatedRole) {
    await recordFailedAttempt(rateKey, env);
    return jsonResponse({ status: 'error', message: 'Unauthorized' }, 401);
  }

  await clearFailedAttempts(rateKey, env);

  const ttlSeconds = resolveSessionTtl(env, authenticatedRole);
  const token = await createSessionToken(
    authenticatedRole,
    authenticatedStation,
    env.SESSION_SIGNING_KEY,
    ttlSeconds
  );

  return jsonResponse(
    {
      status: 'success',
      authenticated: true,
      role: authenticatedRole,
      station: authenticatedStation,
    },
    200,
    { 'Set-Cookie': buildSessionCookie(token, ttlSeconds) }
  );
}
