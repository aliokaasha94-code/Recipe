import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import {
  hashPin,
  verifyPinHash,
  createSessionToken,
  verifySessionToken,
  SESSION_COOKIE_NAME,
  resetMemoryRateLimitsForTest,
} from '../functions/_lib/auth.ts';
import { onRequestGet as loginGet, onRequestPost as loginPost } from '../functions/api/auth/login.ts';
import { onRequestPost as logoutPost } from '../functions/api/auth/logout.ts';
import {
  onRequestGet as inspectionsGet,
  onRequestPost as inspectionsPost,
} from '../functions/api/inspections.ts';
import { onRequest as middlewareOnRequest } from '../functions/_middleware.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function extractCookieValue(setCookieHeader, cookieName = SESSION_COOKIE_NAME) {
  assert.ok(setCookieHeader, 'Expected Set-Cookie header');
  const match = setCookieHeader.match(new RegExp(`^${cookieName}=([^;]+)`));
  assert.ok(match, `Expected ${cookieName} cookie in Set-Cookie header: ${setCookieHeader}`);
  return `${cookieName}=${match[1]}`;
}

function loadAppsScriptContext({ configuredSecret = 'super-secret-token-xyz' } = {}) {
  const gsCode = fs.readFileSync(path.join(REPO_ROOT, 'google_sheets_sync_script.gs'), 'utf8');
  const appendedRows = [];
  let spreadsheetTouched = false;
  const mockRows = [
    [
      'الخميس',
      '2026-12-15',
      '09:00 AM',
      'الشيفت الأول: صباحي',
      'محطة الإسبريسو والفلتر',
      'أحمد',
      '100% ✓',
      'معتمد بالكامل ✓',
      '1. تنظيف البورتافلتر',
    ],
  ];

  const noopRange = {
    getValue: () => 'اليوم',
    getValues: () => mockRows,
    setValues: () => noopRange,
    setBackground: () => noopRange,
    setFontColor: () => noopRange,
    setFontWeight: () => noopRange,
    setFontFamily: () => noopRange,
    setFontSize: () => noopRange,
    setHorizontalAlignment: () => noopRange,
    setVerticalAlignment: () => noopRange,
    setWrapStrategy: () => noopRange,
  };

  const mockSheet = {
    appendRow: (row) => {
      appendedRows.push(row);
    },
    getLastRow: () => 1 + mockRows.length + appendedRows.length,
    getRange: () => noopRange,
    setRowHeight: () => {},
    setFrozenRows: () => {},
    setColumnWidth: () => {},
  };

  const ctx = {
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (key) => (key === 'API_SHARED_SECRET' ? configuredSecret : null),
      }),
    },
    SpreadsheetApp: {
      WrapStrategy: { WRAP: 'WRAP' },
      getActiveSpreadsheet: () => {
        spreadsheetTouched = true;
        return { getActiveSheet: () => mockSheet };
      },
    },
    Utilities: {
      formatDate: () => '2026-12-15',
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (content) => ({
        _content: content,
        getContent() {
          return this._content;
        },
        setMimeType() {
          return this;
        },
      }),
    },
    Date,
    JSON,
    Math,
    Array,
    parseInt,
  };

  vm.createContext(ctx);
  vm.runInContext(gsCode, ctx);
  return {
    ctx,
    getAppendedRows: () => appendedRows,
    wasSpreadsheetTouched: () => spreadsheetTouched,
  };
}

async function buildTestEnv() {
  const [managerHash, espressoHash, traditionalHash, backbarHash] = await Promise.all([
    hashPin('7391', 10000),
    hashPin('4826', 10000),
    hashPin('5914', 10000),
    hashPin('6038', 10000),
  ]);
  return {
    SESSION_SIGNING_KEY: 'test-hmac-signing-key-with-sufficient-entropy-123456',
    MANAGER_PIN_HASH: managerHash,
    STATION_ESPRESSO_PIN_HASH: espressoHash,
    STATION_TRADITIONAL_PIN_HASH: traditionalHash,
    STATION_BACKBAR_PIN_HASH: backbarHash,
    GOOGLE_APPS_SCRIPT_URL: 'https://apps-script.local.test/macros/s/rotated-deployment/exec',
    APPS_SCRIPT_SHARED_SECRET: 'server-only-shared-secret-987654',
  };
}

test('Static client bundles contain zero script.google.com URLs and zero hardcoded PINs or QR bypass tokens', () => {
  const filesToScan = [
    path.join(REPO_ROOT, 'shared/js/security-manager.js'),
    path.join(REPO_ROOT, 'manager-dashboard/app.js'),
    path.join(REPO_ROOT, 'manager-dashboard/index.html'),
  ];

  const forbiddenPatterns = [
    /script\.google\.com/i,
    /['"`]1010['"`]/,
    /['"`]2020['"`]/,
    /['"`]3030['"`]/,
    /['"`]9999['"`]/,
    /PIN:\s*(1010|2020|3030|9999)/,
    /afandi_access/i,
    /validQrTokens/,
  ];

  for (const filePath of filesToScan) {
    const content = fs.readFileSync(filePath, 'utf8');
    for (const pattern of forbiddenPatterns) {
      assert.doesNotMatch(
        content,
        pattern,
        `Found forbidden secret/credential pattern ${pattern} in ${path.relative(REPO_ROOT, filePath)}`
      );
    }
  }
});

test('Apps Script doPost and doGet reject unauthenticated calls without touching SpreadsheetApp', () => {
  const { ctx, getAppendedRows, wasSpreadsheetTouched } = loadAppsScriptContext({
    configuredSecret: 'rotated-secret-123',
  });

  const postOut = ctx.doPost({
    postData: { contents: JSON.stringify({ stationName: 'sec-test-marker' }) },
  });
  const postJson = JSON.parse(postOut.getContent());
  assert.equal(postJson.status, 'error');
  assert.equal(postJson.message, 'Unauthorized');
  assert.equal(getAppendedRows().length, 0);
  assert.equal(wasSpreadsheetTouched(), false);

  const getOut = ctx.doGet({ parameter: {} });
  const getJson = JSON.parse(getOut.getContent());
  assert.equal(getJson.status, 'error');
  assert.equal(getJson.message, 'Unauthorized');
  assert.equal(getJson.records, undefined);
  assert.equal(wasSpreadsheetTouched(), false);

  const wrongTokenPost = ctx.doPost({
    postData: { contents: JSON.stringify({ stationName: 'sec-test-marker', token: 'wrong-secret' }) },
  });
  assert.equal(JSON.parse(wrongTokenPost.getContent()).status, 'error');
  assert.equal(wasSpreadsheetTouched(), false);
});

test('Apps Script fails closed when API_SHARED_SECRET is not configured in Script Properties', () => {
  const { ctx, wasSpreadsheetTouched } = loadAppsScriptContext({ configuredSecret: null });
  const postOut = ctx.doPost({
    postData: { contents: JSON.stringify({ stationName: 'espresso', token: 'anything' }) },
  });
  assert.equal(JSON.parse(postOut.getContent()).status, 'error');
  assert.equal(JSON.parse(postOut.getContent()).message, 'Unauthorized');
  assert.equal(wasSpreadsheetTouched(), false);
});

test('Apps Script doPost and doGet succeed when valid API_SHARED_SECRET is provided', () => {
  const { ctx, getAppendedRows, wasSpreadsheetTouched } = loadAppsScriptContext({
    configuredSecret: 'rotated-secret-123',
  });

  const postOut = ctx.doPost({
    postData: {
      contents: JSON.stringify({
        stationName: 'محطة الإسبريسو والفلتر',
        inspector: 'باريستا اختبار',
        token: 'rotated-secret-123',
      }),
    },
  });
  const postJson = JSON.parse(postOut.getContent());
  assert.equal(postJson.status, 'success');
  assert.equal(getAppendedRows().length, 1);
  assert.equal(wasSpreadsheetTouched(), true);

  const getOut = ctx.doGet({ parameter: { action: 'getLogs', token: 'rotated-secret-123' } });
  const getJson = JSON.parse(getOut.getContent());
  assert.equal(getJson.status, 'success');
  assert.ok(Array.isArray(getJson.records));
  assert.equal(getJson.records.length, 1);
});

test('Cloudflare Pages Functions enforce HttpOnly signed cookies, role separation, rate limiting, and Apps Script proxying', async () => {
  resetMemoryRateLimitsForTest();
  const env = await buildTestEnv();

  // 1. Unauthenticated /api/inspections GET and POST must return 401
  const unauthGet = await inspectionsGet({
    request: new Request('https://recipe.example.com/api/inspections', { method: 'GET' }),
    env,
  });
  assert.equal(unauthGet.status, 401);

  const unauthPost = await inspectionsPost({
    request: new Request('https://recipe.example.com/api/inspections', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stationName: 'espresso' }),
    }),
    env,
  });
  assert.equal(unauthPost.status, 401);

  // 2. Tampered cookie must return 401
  const tamperedPost = await inspectionsPost({
    request: new Request('https://recipe.example.com/api/inspections', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${SESSION_COOKIE_NAME}=eyJyb2xlIjoibWFuYWdlciJ9.invalid-signature`,
      },
      body: JSON.stringify({ stationName: 'espresso' }),
    }),
    env,
  });
  assert.equal(tamperedPost.status, 401);

  // 3. Station login with valid PIN sets HttpOnly, Secure, SameSite=Strict cookie
  const stationLoginResp = await loginPost({
    request: new Request('https://recipe.example.com/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.10' },
      body: JSON.stringify({ pin: '4826', scope: 'station', station: 'espresso' }),
    }),
    env,
  });
  assert.equal(stationLoginResp.status, 200);
  const stationSetCookie = stationLoginResp.headers.get('set-cookie');
  assert.ok(stationSetCookie?.includes('HttpOnly'));
  assert.ok(stationSetCookie?.includes('Secure'));
  assert.ok(stationSetCookie?.includes('SameSite=Strict'));
  const stationCookie = extractCookieValue(stationSetCookie);

  // Verify GET /api/auth/login reports station session
  const sessionCheckResp = await loginGet({
    request: new Request('https://recipe.example.com/api/auth/login', {
      method: 'GET',
      headers: { Cookie: stationCookie },
    }),
    env,
  });
  assert.equal(sessionCheckResp.status, 200);
  const sessionBody = await sessionCheckResp.json();
  assert.equal(sessionBody.authenticated, true);
  assert.equal(sessionBody.role, 'station');
  assert.equal(sessionBody.station, 'espresso');

  // 4. Station cookie cannot GET /api/inspections (manager-only -> 403)
  const stationGetInspections = await inspectionsGet({
    request: new Request('https://recipe.example.com/api/inspections', {
      method: 'GET',
      headers: { Cookie: stationCookie },
    }),
    env,
  });
  assert.equal(stationGetInspections.status, 403);

  // 5. Station cookie CAN POST /api/inspections, forwarding server-only secret to Apps Script
  const originalFetch = globalThis.fetch;
  let capturedUpstreamUrl = null;
  let capturedUpstreamBody = null;
  globalThis.fetch = async (url, init) => {
    capturedUpstreamUrl = String(url);
    capturedUpstreamBody = init?.body ? JSON.parse(String(init.body)) : null;
    if (init?.method === 'POST') {
      return new Response(JSON.stringify({ status: 'success', row: 2 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(
      JSON.stringify({ status: 'success', total: 1, records: [{ station: 'espresso' }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  try {
    const stationPostInspections = await inspectionsPost({
      request: new Request('https://recipe.example.com/api/inspections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: stationCookie },
        body: JSON.stringify({
          stationName: 'محطة الإسبريسو والفلتر',
          token: 'attacker-forged-token',
        }),
      }),
      env,
    });
    assert.equal(stationPostInspections.status, 200);
    assert.equal(capturedUpstreamUrl, env.GOOGLE_APPS_SCRIPT_URL);
    assert.equal(capturedUpstreamBody.token, env.APPS_SCRIPT_SHARED_SECRET);
    assert.equal(capturedUpstreamBody.authenticatedRole, 'station');

    // 6. Manager login allows GET /api/inspections
    const managerLoginResp = await loginPost({
      request: new Request('https://recipe.example.com/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.11' },
        body: JSON.stringify({ pin: '7391', scope: 'manager' }),
      }),
      env,
    });
    assert.equal(managerLoginResp.status, 200);
    const managerCookie = extractCookieValue(managerLoginResp.headers.get('set-cookie'));

    const managerGetResp = await inspectionsGet({
      request: new Request('https://recipe.example.com/api/inspections', {
        method: 'GET',
        headers: { Cookie: managerCookie },
      }),
      env,
    });
    assert.equal(managerGetResp.status, 200);
    assert.ok(capturedUpstreamUrl.includes(`token=${encodeURIComponent(env.APPS_SCRIPT_SHARED_SECRET)}`));
    const managerData = await managerGetResp.json();
    assert.equal(managerData.status, 'success');
    assert.equal(managerData.records.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }

  // 7. Logout clears cookie
  const logoutResp = await logoutPost();
  assert.equal(logoutResp.status, 200);
  const clearCookie = logoutResp.headers.get('set-cookie');
  assert.ok(clearCookie?.includes('Max-Age=0'));
  assert.ok(clearCookie?.includes('HttpOnly'));

  // 8. Rate limiting blocks repeated invalid PIN attempts with 429
  for (let i = 0; i < 5; i++) {
    const failResp = await loginPost({
      request: new Request('https://recipe.example.com/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.55' },
        body: JSON.stringify({ pin: '0000', scope: 'manager' }),
      }),
      env,
    });
    assert.equal(failResp.status, 401);
  }

  const lockedResp = await loginPost({
    request: new Request('https://recipe.example.com/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.55' },
      body: JSON.stringify({ pin: '7391', scope: 'manager' }),
    }),
    env,
  });
  assert.equal(lockedResp.status, 429);
  assert.ok(lockedResp.headers.get('retry-after'));
});

test('Edge middleware requires a valid signed session cookie for sensitive recipe JSON endpoints', async () => {
  const env = await buildTestEnv();
  const next = async () =>
    new Response(JSON.stringify({ station: 'espresso', categories: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });

  // Unauthenticated request with spoofed browser User-Agent and Referer MUST fail with 401
  const spoofedReq = new Request('https://recipe.example.com/1-espresso-station/recipes.json', {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/120.0.0.0',
      Referer: 'https://recipe.example.com/1-espresso-station/',
      'Sec-Fetch-Site': 'same-origin',
      'Sec-Fetch-Dest': 'empty',
    },
  });
  const unauthResp = await middlewareOnRequest({ request: spoofedReq, env, next });
  assert.equal(unauthResp.status, 401);

  // Authenticated request with valid signed session cookie succeeds
  const validToken = await createSessionToken('station', 'espresso', env.SESSION_SIGNING_KEY, 300);
  const authReq = new Request('https://recipe.example.com/1-espresso-station/recipes.json', {
    headers: {
      Cookie: `${SESSION_COOKIE_NAME}=${validToken}`,
      'Sec-Fetch-Dest': 'empty',
    },
  });
  const authResp = await middlewareOnRequest({ request: authReq, env, next });
  assert.equal(authResp.status, 200);
  assert.equal(authResp.headers.get('x-frame-options'), 'DENY');
});

test('Salted PIN hash verification supports PBKDF2-SHA256 and rejects expired session tokens', async () => {
  const hashed = await hashPin('123456', 10000);
  assert.equal(await verifyPinHash('123456', hashed), true);
  assert.equal(await verifyPinHash('654321', hashed), false);

  const expiredToken = await createSessionToken('station', 'espresso', 'signing-key-test', -10);
  assert.equal(await verifySessionToken(expiredToken, 'signing-key-test'), null);
});
