import { buildClearSessionCookie, jsonResponse } from '../../_lib/auth.ts';

/**
 * POST /api/auth/logout
 * Clears the signed HttpOnly session cookie.
 */
export async function onRequestPost(): Promise<Response> {
  return jsonResponse(
    { status: 'success', authenticated: false },
    200,
    { 'Set-Cookie': buildClearSessionCookie() }
  );
}
