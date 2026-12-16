import test from 'node:test';
import assert from 'node:assert/strict';

import { onRequest } from '../functions/_middleware.js';
import { onRequestDelete, onRequestGet, onRequestPost } from '../functions/api/auth.js';
import { SESSION_COOKIE_NAME, signSessionToken } from '../functions/_lib/session.js';

const TEST_ENV = {
  SESSION_SECRET: 'test-super-secret-hmac-key-do-not-use-in-prod-2026',
  PIN_ESPRESSO: '1010',
  PIN_TRADITIONAL: '2020',
  PIN_BACKBAR: '3030',
  PIN_MASTER: '9999',
  SESSION_TTL_SECONDS: '900'
};

function extractCookiePair(setCookieHeader) {
  assert.ok(setCookieHeader, 'Expected Set-Cookie header to be present');
  return setCookieHeader.split(';')[0];
}

function makeNext(body = '{"ok":true}') {
  let called = 0;
  const next = async () => {
    called += 1;
    return new Response(body, {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  };
  return { next, getCallCount: () => called };
}

test('unauthenticated requests with spoofed User-Agent and Referer headers are rejected with 401 and never invoke next()', async () => {
  const req1 = new Request('https://recipes.example.com/1-espresso-station/recipes.json', {
    headers: {
      'User-Agent': 'Mozilla/5.0',
      'Referer': 'https://recipes.example.com/'
    }
  });
  const req2 = new Request('https://recipes.example.com/data/espresso.json', {
    headers: {
      'Referer': 'https://untrusted.example/recipes.example.com'
    }
  });

  // Verify both without env (default context) and with configured env
  for (const ctxEnv of [undefined, TEST_ENV]) {
    const tracker1 = makeNext();
    const res1 = await onRequest({ request: req1, next: tracker1.next, env: ctxEnv });
    assert.equal(res1.status, 401);
    assert.equal(tracker1.getCallCount(), 0, 'next() must not be called for req1');

    const tracker2 = makeNext();
    const res2 = await onRequest({ request: req2, next: tracker2.next, env: ctxEnv });
    assert.equal(res2.status, 401);
    assert.equal(tracker2.getCallCount(), 0, 'next() must not be called for req2');
  }
});

test('all sensitive recipe JSON paths (including URL-encoded paths) require authentication', async () => {
  const paths = [
    '/1-espresso-station/recipes.json',
    '/2-traditional-station/recipes.json',
    '/3-backbar-station/recipes.json',
    '/data/espresso.json',
    '/data/traditional.json',
    '/data/backbar.json',
    '/data%2Fespresso.json'
  ];

  for (const path of paths) {
    const req = new Request(`https://recipes.example.com${path}`, {
      headers: {
        'User-Agent': 'Mozilla/5.0',
        'Referer': 'https://recipes.example.com/1-espresso-station/'
      }
    });
    const tracker = makeNext();
    const res = await onRequest({ request: req, next: tracker.next, env: TEST_ENV });
    assert.equal(res.status, 401, `Expected 401 for ${path}`);
    assert.equal(tracker.getCallCount(), 0, `next() must not be called for ${path}`);
  }
});

test('POST /api/auth issues HttpOnly, Secure, SameSite=Strict signed session cookie on valid PIN and rejects invalid PIN', async () => {
  const badReq = new Request('https://recipes.example.com/api/auth', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Origin': 'https://recipes.example.com'
    },
    body: JSON.stringify({ station: 'espresso', pin: '0000' })
  });
  const badRes = await onRequestPost({ request: badReq, env: TEST_ENV });
  assert.equal(badRes.status, 401);
  assert.equal(badRes.headers.get('set-cookie'), null);

  const goodReq = new Request('https://recipes.example.com/api/auth', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Origin': 'https://recipes.example.com'
    },
    body: JSON.stringify({ station: 'espresso', pin: '1010' })
  });
  const goodRes = await onRequestPost({ request: goodReq, env: TEST_ENV });
  assert.equal(goodRes.status, 200);

  const setCookie = goodRes.headers.get('set-cookie');
  assert.ok(setCookie && setCookie.startsWith(`${SESSION_COOKIE_NAME}=`));
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /Secure/i);
  assert.match(setCookie, /SameSite=Strict/i);
  assert.match(setCookie, /Max-Age=900/i);

  const body = await goodRes.json();
  assert.equal(body.authenticated, true);
  assert.equal(body.station, 'espresso');
  assert.equal(body.isMaster, false);
});

test('valid signed session cookie grants HTTP 200 for authorized station and enforces station scoping', async () => {
  // Authenticate as espresso station
  const authRes = await onRequestPost({
    request: new Request('https://recipes.example.com/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ station: 'espresso', pin: '1010' })
    }),
    env: TEST_ENV
  });
  assert.equal(authRes.status, 200);
  const cookiePair = extractCookiePair(authRes.headers.get('set-cookie'));

  // Authorized: espresso recipe JSON
  const okTracker = makeNext('{"station":{"name":"Espresso"}}');
  const okRes = await onRequest({
    request: new Request('https://recipes.example.com/1-espresso-station/recipes.json', {
      headers: {
        'Cookie': cookiePair,
        'Referer': 'https://recipes.example.com/1-espresso-station/'
      }
    }),
    next: okTracker.next,
    env: TEST_ENV
  });
  assert.equal(okRes.status, 200);
  assert.equal(okTracker.getCallCount(), 1);
  assert.deepEqual(await okRes.json(), { station: { name: 'Espresso' } });

  // Forbidden: espresso session requesting traditional station recipes
  const wrongStationTracker = makeNext();
  const wrongStationRes = await onRequest({
    request: new Request('https://recipes.example.com/2-traditional-station/recipes.json', {
      headers: {
        'Cookie': cookiePair,
        'Referer': 'https://recipes.example.com/2-traditional-station/'
      }
    }),
    next: wrongStationTracker.next,
    env: TEST_ENV
  });
  assert.equal(wrongStationRes.status, 403);
  assert.equal(wrongStationTracker.getCallCount(), 0);

  // Master PIN accesses all stations
  const masterAuthRes = await onRequestPost({
    request: new Request('https://recipes.example.com/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ station: 'master', pin: '9999' })
    }),
    env: TEST_ENV
  });
  assert.equal(masterAuthRes.status, 200);
  const masterCookie = extractCookiePair(masterAuthRes.headers.get('set-cookie'));

  const masterTracker = makeNext('{"station":{"name":"Traditional"}}');
  const masterRes = await onRequest({
    request: new Request('https://recipes.example.com/2-traditional-station/recipes.json', {
      headers: { 'Cookie': masterCookie }
    }),
    next: masterTracker.next,
    env: TEST_ENV
  });
  assert.equal(masterRes.status, 200);
  assert.equal(masterTracker.getCallCount(), 1);
});

test('expired, tampered, or wrong-secret session cookies return HTTP 401 and do not invoke next()', async () => {
  const now = Math.floor(Date.now() / 1000);

  // Expired token
  const expiredToken = await signSessionToken(
    { station: 'espresso', role: 'station', iat: now - 1200, exp: now - 60 },
    TEST_ENV.SESSION_SECRET
  );
  const expiredTracker = makeNext();
  const expiredRes = await onRequest({
    request: new Request('https://recipes.example.com/1-espresso-station/recipes.json', {
      headers: { 'Cookie': `${SESSION_COOKIE_NAME}=${expiredToken}` }
    }),
    next: expiredTracker.next,
    env: TEST_ENV
  });
  assert.equal(expiredRes.status, 401);
  assert.equal(expiredTracker.getCallCount(), 0);
  const expiredBody = await expiredRes.json();
  assert.equal(expiredBody.code, 'SESSION_EXPIRED');

  // Tampered token
  const validToken = await signSessionToken(
    { station: 'espresso', role: 'station', iat: now, exp: now + 900 },
    TEST_ENV.SESSION_SECRET
  );
  const tamperedToken = validToken.slice(0, -4) + 'AAAA';
  const tamperedTracker = makeNext();
  const tamperedRes = await onRequest({
    request: new Request('https://recipes.example.com/1-espresso-station/recipes.json', {
      headers: { 'Cookie': `${SESSION_COOKIE_NAME}=${tamperedToken}` }
    }),
    next: tamperedTracker.next,
    env: TEST_ENV
  });
  assert.equal(tamperedRes.status, 401);
  assert.equal(tamperedTracker.getCallCount(), 0);

  // Wrong secret token
  const wrongSecretToken = await signSessionToken(
    { station: 'espresso', role: 'station', iat: now, exp: now + 900 },
    'different-secret-key'
  );
  const wrongSecretTracker = makeNext();
  const wrongSecretRes = await onRequest({
    request: new Request('https://recipes.example.com/1-espresso-station/recipes.json', {
      headers: { 'Cookie': `${SESSION_COOKIE_NAME}=${wrongSecretToken}` }
    }),
    next: wrongSecretTracker.next,
    env: TEST_ENV
  });
  assert.equal(wrongSecretRes.status, 401);
  assert.equal(wrongSecretTracker.getCallCount(), 0);
});

test('malformed or cross-origin Referer headers are rejected safely without throwing uncaught exceptions', async () => {
  const now = Math.floor(Date.now() / 1000);
  const validToken = await signSessionToken(
    { station: 'espresso', role: 'station', iat: now, exp: now + 900 },
    TEST_ENV.SESSION_SECRET
  );

  // Malformed Referer URL
  const malformedTracker = makeNext();
  const malformedRes = await onRequest({
    request: new Request('https://recipes.example.com/1-espresso-station/recipes.json', {
      headers: {
        'Cookie': `${SESSION_COOKIE_NAME}=${validToken}`,
        'Referer': ':::not-a-valid-url:::'
      }
    }),
    next: malformedTracker.next,
    env: TEST_ENV
  });
  assert.equal(malformedRes.status, 403);
  assert.equal(malformedTracker.getCallCount(), 0);

  // Cross-origin substring Referer URL
  const crossOriginTracker = makeNext();
  const crossOriginRes = await onRequest({
    request: new Request('https://recipes.example.com/1-espresso-station/recipes.json', {
      headers: {
        'Cookie': `${SESSION_COOKIE_NAME}=${validToken}`,
        'Referer': 'https://untrusted.example/recipes.example.com'
      }
    }),
    next: crossOriginTracker.next,
    env: TEST_ENV
  });
  assert.equal(crossOriginRes.status, 403);
  assert.equal(crossOriginTracker.getCallCount(), 0);
});

test('GET /api/auth and DELETE /api/auth validate and clear sessions', async () => {
  // Unauthenticated GET
  const unauthGet = await onRequestGet({
    request: new Request('https://recipes.example.com/api/auth?station=espresso'),
    env: TEST_ENV
  });
  assert.equal(unauthGet.status, 401);

  // Login then GET
  const loginRes = await onRequestPost({
    request: new Request('https://recipes.example.com/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ station: 'espresso', pin: '1010' })
    }),
    env: TEST_ENV
  });
  const cookiePair = extractCookiePair(loginRes.headers.get('set-cookie'));

  const authGet = await onRequestGet({
    request: new Request('https://recipes.example.com/api/auth?station=espresso', {
      headers: { 'Cookie': cookiePair }
    }),
    env: TEST_ENV
  });
  assert.equal(authGet.status, 200);
  const authGetBody = await authGet.json();
  assert.equal(authGetBody.authenticated, true);

  // Station mismatch on GET
  const mismatchGet = await onRequestGet({
    request: new Request('https://recipes.example.com/api/auth?station=backbar', {
      headers: { 'Cookie': cookiePair }
    }),
    env: TEST_ENV
  });
  assert.equal(mismatchGet.status, 403);

  // DELETE clears cookie
  const delRes = await onRequestDelete();
  assert.equal(delRes.status, 200);
  const clearCookie = delRes.headers.get('set-cookie');
  assert.match(clearCookie, /Max-Age=0/i);
  assert.match(clearCookie, /HttpOnly/i);
  assert.match(clearCookie, /Secure/i);
  assert.match(clearCookie, /SameSite=Strict/i);
});

test('POST /api/auth fails closed with 503 when environment bindings are missing', async () => {
  const res = await onRequestPost({
    request: new Request('https://recipes.example.com/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ station: 'espresso', pin: '1010' })
    }),
    env: {}
  });
  assert.equal(res.status, 503);
});

test('static HTML, CSS, JS, and non-recipe assets remain publicly accessible', async () => {
  const publicPaths = [
    '/1-espresso-station/index.html',
    '/shared/css/security.css',
    '/shared/js/security-manager.js',
    '/shared/js/drink-image-map.json'
  ];

  for (const path of publicPaths) {
    const tracker = makeNext('ok');
    const res = await onRequest({
      request: new Request(`https://recipes.example.com${path}`),
      next: tracker.next,
      env: TEST_ENV
    });
    assert.equal(res.status, 200, `Expected 200 for public asset ${path}`);
    assert.equal(tracker.getCallCount(), 1, `Expected next() to be called for ${path}`);
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  }
});
