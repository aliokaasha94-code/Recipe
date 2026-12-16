/**
 * Cloudflare Pages Edge Security Middleware
 * Emad Afandi SOP & Recipe Intellectual Property Guard
 */
import {
  detectRecipePathStation,
  getSessionCookie,
  isAuthorizedForStation,
  isSameOriginHeader,
  verifySessionToken
} from './_lib/session.js';

function isProtectedRecipeJson(pathname) {
  let decodedPath = pathname;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    // Keep raw pathname if percent-encoding is malformed
  }
  const normalized = decodedPath.toLowerCase();
  return (
    normalized.endsWith('.json') &&
    (
      normalized.includes('recipe') ||
      normalized.includes('espresso') ||
      normalized.includes('traditional') ||
      normalized.includes('backbar') ||
      normalized.includes('data/')
    )
  );
}

function buildAuthErrorResponse(status, error, code, message) {
  return new Response(JSON.stringify({
    status,
    error,
    code,
    message,
    station: 'Emad Afandi Smart Bar SOP'
  }, null, 2), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Robots-Tag': 'noindex, nofollow, noarchive',
      'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
      'Pragma': 'no-cache',
      'Access-Control-Allow-Origin': 'null'
    }
  });
}

export async function onRequest(context) {
  const { request, next, env = {} } = context;
  const url = new URL(request.url);
  const pathname = url.pathname.toLowerCase();

  // 1. Guard all sensitive recipe JSON datasets with server-side session verification
  if (isProtectedRecipeJson(url.pathname)) {
    const sessionToken = getSessionCookie(request);
    const verification = await verifySessionToken(sessionToken, env.SESSION_SECRET);

    if (!verification.valid) {
      const code = verification.reason === 'expired' ? 'SESSION_EXPIRED' : 'AUTH_REQUIRED';
      return buildAuthErrorResponse(
        401,
        'Unauthorized',
        code,
        '🔒 مطلوب تسجيل الدخول للوصول إلى وصفات ومعايير التشغيل الخاصة بكافيه ومحمصة عماد أفندي.'
      );
    }

    // Verify station authorization (master accesses all stations; station tokens access their own)
    const targetStation = detectRecipePathStation(url.pathname);
    if (!isAuthorizedForStation(verification.payload, targetStation)) {
      return buildAuthErrorResponse(
        403,
        'Forbidden',
        'STATION_FORBIDDEN',
        '🔒 صلاحية الجلسة الحالية لا تسمح بالوصول إلى بيانات هذه المحطة.'
      );
    }

    // Secondary defense in depth: strict origin parsing for Referer / Origin if present
    const referer = request.headers.get('referer');
    const origin = request.headers.get('origin');
    if (!isSameOriginHeader(referer, url.origin) || !isSameOriginHeader(origin, url.origin)) {
      return buildAuthErrorResponse(
        403,
        'Forbidden',
        'INVALID_ORIGIN',
        '🔒 يُحظر طلب بيانات الوصفات من مصدر غير موثوق.'
      );
    }
  }

  // 2. Process Request and Inject Fortress Security Headers
  const response = await next();
  const headers = new Headers(response.headers);

  // Anti-Clickjacking & Anti-Framing
  headers.set('X-Frame-Options', 'DENY');
  // Anti-MIME Sniffing
  headers.set('X-Content-Type-Options', 'nosniff');
  // Strict Referrer Policy
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  // Search Engine Blacklist
  headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet');
  // Cache Prevention for Sensitive Dynamic Assets
  if (pathname.endsWith('.html') || pathname.endsWith('.json') || pathname.includes('manager-dashboard')) {
    headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    headers.set('Pragma', 'no-cache');
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: headers
  });
}
