import {
  type AuthEnv,
  getSessionFromRequest,
  jsonResponse,
} from '../_lib/auth.ts';

interface PagesContext {
  request: Request;
  env: AuthEnv;
}

/**
 * GET /api/inspections
 * Manager-only endpoint that proxies inspection log reads to Google Apps Script
 * using the server-only GOOGLE_APPS_SCRIPT_URL and APPS_SCRIPT_SHARED_SECRET.
 */
export async function onRequestGet(context: PagesContext): Promise<Response> {
  const { request, env } = context;
  const session = await getSessionFromRequest(request, env);

  if (!session) {
    return jsonResponse({ status: 'error', message: 'Unauthorized' }, 401);
  }

  if (session.role !== 'manager') {
    return jsonResponse({ status: 'error', message: 'Forbidden: manager role required' }, 403);
  }

  if (!env.GOOGLE_APPS_SCRIPT_URL || !env.APPS_SCRIPT_SHARED_SECRET) {
    return jsonResponse({ status: 'error', message: 'Inspection backend is not configured' }, 503);
  }

  try {
    const upstreamUrl = new URL(env.GOOGLE_APPS_SCRIPT_URL);
    upstreamUrl.searchParams.set('action', 'getLogs');
    upstreamUrl.searchParams.set('token', env.APPS_SCRIPT_SHARED_SECRET);

    const upstreamResp = await fetch(upstreamUrl.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });

    const rawText = await upstreamResp.text();
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      return jsonResponse({ status: 'error', message: 'Invalid upstream response' }, 502);
    }

    if (!upstreamResp.ok || parsed.status === 'error') {
      return jsonResponse(
        { status: 'error', message: 'Failed to retrieve inspection records' },
        upstreamResp.status === 401 ? 502 : 502
      );
    }

    return jsonResponse(parsed, 200);
  } catch {
    return jsonResponse({ status: 'error', message: 'Unable to reach inspection service' }, 502);
  }
}

/**
 * POST /api/inspections
 * Station or manager endpoint that proxies hygiene checklist submissions to Google Apps Script
 * using the server-only GOOGLE_APPS_SCRIPT_URL and APPS_SCRIPT_SHARED_SECRET.
 */
export async function onRequestPost(context: PagesContext): Promise<Response> {
  const { request, env } = context;
  const session = await getSessionFromRequest(request, env);

  if (!session) {
    return jsonResponse({ status: 'error', message: 'Unauthorized' }, 401);
  }

  if (session.role !== 'station' && session.role !== 'manager') {
    return jsonResponse({ status: 'error', message: 'Forbidden' }, 403);
  }

  if (!env.GOOGLE_APPS_SCRIPT_URL || !env.APPS_SCRIPT_SHARED_SECRET) {
    return jsonResponse({ status: 'error', message: 'Inspection backend is not configured' }, 503);
  }

  let payload: Record<string, unknown>;
  try {
    const parsed = await request.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return jsonResponse({ status: 'error', message: 'Invalid inspection payload' }, 400);
    }
    payload = parsed as Record<string, unknown>;
  } catch {
    return jsonResponse({ status: 'error', message: 'Invalid JSON request body' }, 400);
  }

  // Strip any client-supplied auth fields and inject server-only shared secret
  const { token: _clientToken, apiSecret: _clientSecret, ...sanitizedPayload } = payload;
  const forwardBody = {
    ...sanitizedPayload,
    authenticatedRole: session.role,
    authenticatedStation: session.station,
    token: env.APPS_SCRIPT_SHARED_SECRET,
  };

  try {
    const upstreamResp = await fetch(env.GOOGLE_APPS_SCRIPT_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(forwardBody),
    });

    const rawText = await upstreamResp.text();
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      return jsonResponse({ status: 'error', message: 'Invalid upstream response' }, 502);
    }

    if (!upstreamResp.ok || parsed.status === 'error') {
      return jsonResponse({ status: 'error', message: 'Failed to submit inspection record' }, 502);
    }

    return jsonResponse(parsed, 200);
  } catch {
    return jsonResponse({ status: 'error', message: 'Unable to reach inspection service' }, 502);
  }
}
