/**
 * Cloudflare Pages Function: /api/inspections
 *
 * Enforces Cloudflare Access Zero Trust SSO by cryptographically verifying
 * the `Cf-Access-Jwt-Assertion` JWT signature, issuer, audience, and expiry
 * against the Cloudflare Access JWKS endpoint before proxying inspection
 * reads (GET) and writes (POST) to Google Apps Script using a server-only
 * shared secret.
 *
 * Required Cloudflare Pages environment secrets / variables:
 *   - CF_ACCESS_TEAM_DOMAIN      e.g. "emad-afandi.cloudflareaccess.com"
 *   - CF_ACCESS_AUD              Cloudflare Access Application Audience (AUD) tag(s), comma-separated
 *   - CF_ACCESS_MANAGER_AUD      (Optional) Stricter Manager Application AUD tag(s) for GET requests
 *   - GOOGLE_APPS_SCRIPT_URL     Redeployed Google Apps Script Web App exec URL
 *   - APPS_SCRIPT_SHARED_SECRET  Server-only shared secret matching Apps Script API_SHARED_SECRET
 */

export interface Env {
  CF_ACCESS_TEAM_DOMAIN: string;
  CF_ACCESS_AUD: string;
  CF_ACCESS_MANAGER_AUD?: string;
  GOOGLE_APPS_SCRIPT_URL: string;
  APPS_SCRIPT_SHARED_SECRET: string;
}

export interface PagesFunctionContext {
  request: Request;
  env: Env;
}

interface JwtHeader {
  alg?: string;
  kid?: string;
  typ?: string;
}

export interface CloudflareAccessClaims {
  aud: string | string[];
  iss: string;
  sub?: string;
  email?: string;
  exp: number;
  nbf?: number;
  iat?: number;
  type?: string;
  common_name?: string;
}

interface JwkKey extends JsonWebKey {
  kid?: string;
  kty?: string;
  use?: string;
  alg?: string;
}

interface JwksResponse {
  keys?: JwkKey[];
}

const JWKS_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const jwksCache = new Map<string, { keys: JwkKey[]; expiresAt: number }>();

const JSON_SECURITY_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
  'Pragma': 'no-cache',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
};

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: JSON_SECURITY_HEADERS,
  });
}

function normalizeTeamIssuer(teamDomain: string): string {
  const trimmed = teamDomain.trim().replace(/\/+$/, '');
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed.replace(/^http:\/\//i, 'https://');
  }
  return `https://${trimmed}`;
}

function parseAllowedAudiences(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function decodeBase64UrlToBytes(segment: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) {
    throw new Error('Invalid base64url encoding');
  }
  const padded = segment + '='.repeat((4 - (segment.length % 4)) % 4);
  const base64 = padded.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function decodeBase64UrlJson<T>(segment: string): T {
  const bytes = decodeBase64UrlToBytes(segment);
  const json = new TextDecoder().decode(bytes);
  return JSON.parse(json) as T;
}

async function fetchJwksKeys(issuer: string, forceRefresh = false): Promise<JwkKey[]> {
  const jwksUrl = `${issuer}/cdn-cgi/access/certs`;
  const now = Date.now();
  const cached = jwksCache.get(jwksUrl);

  if (!forceRefresh && cached && cached.expiresAt > now) {
    return cached.keys;
  }

  const resp = await fetch(jwksUrl, {
    headers: { Accept: 'application/json' },
  });
  if (!resp.ok) {
    throw new Error(`Failed to fetch Cloudflare Access JWKS (${resp.status})`);
  }

  const data = (await resp.json()) as JwksResponse;
  const keys = Array.isArray(data.keys) ? data.keys : [];
  jwksCache.set(jwksUrl, { keys, expiresAt: now + JWKS_CACHE_TTL_MS });
  return keys;
}

export function clearJwksCache(): void {
  jwksCache.clear();
}

export async function verifyCloudflareAccessJwt(
  token: string,
  teamDomain: string,
  allowedAudiences: string[]
): Promise<CloudflareAccessClaims> {
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((p) => p.length === 0)) {
    throw new Error('Malformed JWT');
  }

  const [headerB64, payloadB64, signatureB64] = parts;
  const header = decodeBase64UrlJson<JwtHeader>(headerB64);
  const payload = decodeBase64UrlJson<CloudflareAccessClaims>(payloadB64);

  // Enforce RS256 to prevent algorithm confusion / unsigned JWT attacks
  if (header.alg !== 'RS256') {
    throw new Error('Unsupported JWT algorithm');
  }
  if (!header.kid || typeof header.kid !== 'string') {
    throw new Error('Missing JWT kid');
  }

  const expectedIssuer = normalizeTeamIssuer(teamDomain);
  if (typeof payload.iss !== 'string' || payload.iss.replace(/\/+$/, '') !== expectedIssuer) {
    throw new Error('Invalid JWT issuer');
  }

  const tokenAudiences = Array.isArray(payload.aud)
    ? payload.aud
    : typeof payload.aud === 'string'
      ? [payload.aud]
      : [];
  const hasValidAudience = tokenAudiences.some((aud) => allowedAudiences.includes(aud));
  if (!hasValidAudience) {
    throw new Error('Invalid JWT audience');
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) || nowSeconds >= payload.exp) {
    throw new Error('JWT expired');
  }
  if (payload.nbf !== undefined && (typeof payload.nbf !== 'number' || nowSeconds < payload.nbf)) {
    throw new Error('JWT not yet valid');
  }

  let keys = await fetchJwksKeys(expectedIssuer, false);
  let jwk = keys.find(
    (k) => k.kid === header.kid && k.kty === 'RSA' && (!k.use || k.use === 'sig')
  );

  // Support Cloudflare Access key rotation by refreshing JWKS once if kid is missing
  if (!jwk) {
    keys = await fetchJwksKeys(expectedIssuer, true);
    jwk = keys.find(
      (k) => k.kid === header.kid && k.kty === 'RSA' && (!k.use || k.use === 'sig')
    );
  }

  if (!jwk) {
    throw new Error('Matching JWK not found');
  }

  const cryptoKey = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify']
  );

  const signingInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
  const signatureBytes = decodeBase64UrlToBytes(signatureB64);

  const isValid = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    signatureBytes,
    signingInput
  );

  if (!isValid) {
    throw new Error('Invalid JWT signature');
  }

  return payload;
}

async function authenticateRequest(
  request: Request,
  env: Env,
  requireManagerAudience: boolean
): Promise<{ claims?: CloudflareAccessClaims; errorResponse?: Response }> {
  const jwt = request.headers.get('Cf-Access-Jwt-Assertion')?.trim();
  if (!jwt) {
    return {
      errorResponse: jsonResponse(
        {
          status: 'error',
          error: 'Unauthorized',
          message: 'Missing Cloudflare Access identity token (Cf-Access-Jwt-Assertion).',
        },
        401
      ),
    };
  }

  const teamDomain = env?.CF_ACCESS_TEAM_DOMAIN?.trim();
  const allowedAuds = requireManagerAudience && env?.CF_ACCESS_MANAGER_AUD?.trim()
    ? parseAllowedAudiences(env.CF_ACCESS_MANAGER_AUD)
    : parseAllowedAudiences(env?.CF_ACCESS_AUD);

  if (!teamDomain || allowedAuds.length === 0) {
    return {
      errorResponse: jsonResponse(
        {
          status: 'error',
          error: 'Server Configuration Error',
          message: 'Cloudflare Access verification environment variables are not configured.',
        },
        500
      ),
    };
  }

  try {
    const claims = await verifyCloudflareAccessJwt(jwt, teamDomain, allowedAuds);
    return { claims };
  } catch {
    return {
      errorResponse: jsonResponse(
        {
          status: 'error',
          error: 'Unauthorized',
          message: 'Invalid or expired Cloudflare Access identity token.',
        },
        401
      ),
    };
  }
}

export async function onRequestGet(context: PagesFunctionContext): Promise<Response> {
  const { request, env } = context;

  const auth = await authenticateRequest(request, env, true);
  if (auth.errorResponse) {
    return auth.errorResponse;
  }

  if (!env.GOOGLE_APPS_SCRIPT_URL || !env.APPS_SCRIPT_SHARED_SECRET) {
    return jsonResponse(
      {
        status: 'error',
        error: 'Server Configuration Error',
        message: 'Apps Script proxy secrets are not configured.',
      },
      500
    );
  }

  try {
    const targetUrl = new URL(env.GOOGLE_APPS_SCRIPT_URL);
    targetUrl.searchParams.set('action', 'getLogs');
    targetUrl.searchParams.set('secret', env.APPS_SCRIPT_SHARED_SECRET);

    const upstream = await fetch(targetUrl.toString(), {
      method: 'GET',
      redirect: 'follow',
      headers: { Accept: 'application/json' },
    });

    const bodyText = await upstream.text();
    if (!upstream.ok) {
      return jsonResponse(
        {
          status: 'error',
          message: `Upstream Apps Script error (${upstream.status})`,
        },
        502
      );
    }

    try {
      const parsed = JSON.parse(bodyText) as Record<string, unknown>;
      return jsonResponse(parsed, parsed.status === 'error' ? 502 : 200);
    } catch {
      return jsonResponse(
        {
          status: 'error',
          message: 'Invalid JSON response from Apps Script',
        },
        502
      );
    }
  } catch {
    return jsonResponse(
      {
        status: 'error',
        message: 'Failed to reach Apps Script backend',
      },
      502
    );
  }
}

export async function onRequestPost(context: PagesFunctionContext): Promise<Response> {
  const { request, env } = context;

  const auth = await authenticateRequest(request, env, false);
  if (auth.errorResponse) {
    return auth.errorResponse;
  }

  if (!env.GOOGLE_APPS_SCRIPT_URL || !env.APPS_SCRIPT_SHARED_SECRET) {
    return jsonResponse(
      {
        status: 'error',
        error: 'Server Configuration Error',
        message: 'Apps Script proxy secrets are not configured.',
      },
      500
    );
  }

  let payload: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return jsonResponse({ status: 'error', message: 'Invalid JSON payload' }, 400);
    }
    payload = { ...(parsed as Record<string, unknown>) };
  } catch {
    return jsonResponse({ status: 'error', message: 'Invalid JSON payload' }, 400);
  }

  // Attach server-only shared secret and verified Cloudflare Access identity
  payload.secret = env.APPS_SCRIPT_SHARED_SECRET;
  const verifiedIdentity = auth.claims?.email || auth.claims?.common_name || auth.claims?.sub;
  if (verifiedIdentity) {
    payload.verifiedBy = verifiedIdentity;
  }

  try {
    const upstream = await fetch(env.GOOGLE_APPS_SCRIPT_URL, {
      method: 'POST',
      redirect: 'follow',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const bodyText = await upstream.text();
    if (!upstream.ok) {
      return jsonResponse(
        {
          status: 'error',
          message: `Upstream Apps Script error (${upstream.status})`,
        },
        502
      );
    }

    try {
      const parsed = JSON.parse(bodyText) as Record<string, unknown>;
      return jsonResponse(parsed, parsed.status === 'error' ? 502 : 200);
    } catch {
      return jsonResponse(
        {
          status: 'error',
          message: 'Invalid JSON response from Apps Script',
        },
        502
      );
    }
  } catch {
    return jsonResponse(
      {
        status: 'error',
        message: 'Failed to reach Apps Script backend',
      },
      502
    );
  }
}

export async function onRequest(context: PagesFunctionContext): Promise<Response> {
  const method = context.request.method.toUpperCase();
  if (method === 'GET') {
    return onRequestGet(context);
  }
  if (method === 'POST') {
    return onRequestPost(context);
  }
  return jsonResponse(
    {
      status: 'error',
      error: 'Method Not Allowed',
      message: `Method ${method} is not allowed on /api/inspections.`,
    },
    405
  );
}
