/**
 * Cloudflare Pages Edge Security Middleware
 * Emad Afandi SOP & Recipe Intellectual Property Guard
 */
import { getSessionFromRequest } from './_lib/auth.ts';

function isProtectedRecipeJson(pathname) {
  return (
    pathname.endsWith('.json') &&
    (pathname.includes('recipe') ||
      pathname.includes('espresso') ||
      pathname.includes('traditional') ||
      pathname.includes('backbar') ||
      pathname.includes('data/'))
  );
}

export async function onRequest(context) {
  const { request, env, next } = context;
  const url = new URL(request.url);
  const pathname = url.pathname.toLowerCase();

  // 1. Guard all sensitive recipe JSON datasets with signed session cookie verification
  if (isProtectedRecipeJson(pathname)) {
    const session = await getSessionFromRequest(request, env);
    if (!session) {
      return new Response(
        JSON.stringify(
          {
            status: 401,
            error: 'Unauthorized',
            message:
              '🔒 يرجى تسجيل الدخول برمز المحطة المعتمد للوصول إلى وصفات ومعايير كافيه ومحمصة عماد أفندي.',
            station: 'Emad Afandi Smart Bar SOP',
          },
          null,
          2
        ),
        {
          status: 401,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'X-Robots-Tag': 'noindex, nofollow, noarchive',
            'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
            'Access-Control-Allow-Origin': 'null',
          },
        }
      );
    }

    // Defense-in-depth: also block direct top-level document navigation to raw JSON
    const secFetchDest = request.headers.get('sec-fetch-dest');
    if (secFetchDest === 'document') {
      return new Response(
        JSON.stringify(
          {
            status: 403,
            error: 'Access Denied',
            message:
              '🔒 هذا المحتوى ملكية فكرية وسرية تجارية خاصة بكافيه ومحمصة عماد أفندي. يُحظر التحميل المباشر أو استخراج البيانات.',
            station: 'Emad Afandi Smart Bar SOP',
          },
          null,
          2
        ),
        {
          status: 403,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'X-Robots-Tag': 'noindex, nofollow, noarchive',
            'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
            'Access-Control-Allow-Origin': 'null',
          },
        }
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
