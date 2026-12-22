import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import AxeBuilder from '@axe-core/playwright';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.json': 'application/json'
};

function startStaticServer(dir) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      let filePath = path.join(dir, urlPath === '/' ? 'index.html' : urlPath);
      if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
        filePath = path.join(filePath, 'index.html');
      }
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
        fs.createReadStream(filePath).pipe(res);
      } else {
        res.writeHead(404);
        res.end('Not found');
      }
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

const AXE_RULES = [
  'label',
  'select-name',
  'form-field-multiple-labels',
  'aria-input-field-name',
  'meta-viewport',
  'bypass',
  'region',
  'landmark-one-main',
  'landmark-no-duplicate-main',
  'page-has-heading-one',
  'heading-order',
  'th-has-data-cells',
  'scope-attr-valid',
  'autocomplete-valid'
];

async function runAxe(page, label) {
  const results = await new AxeBuilder({ page })
    .withRules(AXE_RULES)
    .analyze();
  if (results.violations.length > 0) {
    console.error(`[FAIL] ${label} had ${results.violations.length} axe violation(s):`);
    for (const v of results.violations) {
      console.error(`  - ${v.id}: ${v.help}`);
      for (const n of v.nodes) {
        console.error(`      ${n.target.join(' ')} :: ${n.failureSummary}`);
      }
    }
    return results.violations.length;
  }
  console.log(`[PASS] ${label}: 0 violations`);
  return 0;
}

async function verifySkipLink(page, label) {
  await page.keyboard.press('Tab');
  const isSkipFocused = await page.evaluate(() => {
    const active = document.activeElement;
    return Boolean(active && active.matches('a.skip-link[href="#main-content"]'));
  });
  if (!isSkipFocused) {
    console.error(`[FAIL] ${label}: first Tab did not focus a.skip-link[href="#main-content"]`);
    return 1;
  }
  await page.keyboard.press('Enter');
  const mainFocused = await page.evaluate(() => document.activeElement?.id === 'main-content');
  if (!mainFocused) {
    console.error(`[FAIL] ${label}: activating skip link did not move focus to #main-content`);
    return 1;
  }
  console.log(`[PASS] ${label}: skip link focuses #main-content`);
  return 0;
}

const STATION_AUTOCOMPLETE = {
  '#checklist-inspector-name': 'name'
};

const STATION_ROUTES = new Set([
  '/1-espresso-station/index.html',
  '/2-traditional-station/index.html',
  '/3-backbar-station/index.html'
]);

async function assertAutocompleteTokens(page, label, expectedMap) {
  const failures = await page.evaluate((map) => {
    const errs = [];
    for (const [selector, expected] of Object.entries(map)) {
      const el = document.querySelector(selector);
      if (!el) {
        errs.push(`${selector}: element not found`);
        continue;
      }
      const actual = (el.getAttribute('autocomplete') || '').trim();
      if (!actual || actual.toLowerCase() === 'off' || actual !== expected) {
        errs.push(`${selector}: expected autocomplete="${expected}", got "${actual || '(missing)'}"`);
      }
    }
    return errs;
  }, expectedMap);

  if (failures.length > 0) {
    console.error(`[FAIL] ${label} autocomplete token check failed:`);
    for (const f of failures) {
      console.error(`  - ${f}`);
    }
    return failures.length;
  }
  console.log(`[PASS] ${label}: all ${Object.keys(expectedMap).length} personal-data autocomplete tokens verified`);
  return 0;
}

const { server, baseUrl } = await startStaticServer(rootDir);
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || undefined,
  args: ['--no-sandbox']
});

let totalViolations = 0;

try {
  const context = await browser.newContext();
  await context.addInitScript(() => {
    try {
      sessionStorage.setItem('emad_qr_authorized', 'true');
      sessionStorage.setItem('emad_pin_auth_espresso', 'true');
      sessionStorage.setItem('emad_pin_auth_traditional', 'true');
      sessionStorage.setItem('emad_pin_auth_backbar', 'true');
      sessionStorage.setItem('emad_pin_auth_1-espresso-station', 'true');
      sessionStorage.setItem('emad_pin_auth_2-traditional-station', 'true');
      sessionStorage.setItem('emad_pin_auth_3-backbar-station', 'true');
    } catch {}
  });
  const page = await context.newPage();

  const pagesToCheck = [
    '/index.html',
    '/manager-dashboard/index.html',
    '/1-espresso-station/index.html',
    '/2-traditional-station/index.html',
    '/3-backbar-station/index.html'
  ];

  for (const route of pagesToCheck) {
    await page.goto(`${baseUrl}${route}`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(300);
    // Unlock vault/lock overlays so main landmarks, headings, and skip links are audited on the active view
    await page.evaluate(() => {
      document.body.classList.add('vault-unlocked');
      if (window.EmadSecurity && typeof window.EmadSecurity.hideAllOverlays === 'function') {
        window.EmadSecurity.hideAllOverlays();
      }
      const dashLock = document.getElementById('dashboard-lock-overlay');
      if (dashLock && typeof dashLock.close === 'function' && dashLock.open) {
        dashLock.close();
      }
      document.querySelectorAll('dialog[open]').forEach((d) => {
        if (typeof d.close === 'function') d.close();
      });
      if (document.activeElement && typeof document.activeElement.blur === 'function') {
        document.activeElement.blur();
      }
      const sel = window.getSelection();
      if (sel) sel.removeAllRanges();
    });
    // Ensure focus starts at top of document before testing Tab to skip link
    await page.waitForTimeout(400);
    await page.evaluate(() => {
      document.body.classList.add('vault-unlocked');
      document.body.setAttribute('tabindex', '-1');
      document.body.focus();
      document.body.removeAttribute('tabindex');
    });
    totalViolations += await verifySkipLink(page, `Recipe: ${route}`);
    totalViolations += await runAxe(page, `Recipe: ${route}`);
    if (STATION_ROUTES.has(route)) {
      totalViolations += await assertAutocompleteTokens(
        page,
        `Recipe: ${route}`,
        STATION_AUTOCOMPLETE
      );
    }
  }

  // Also test the dynamically injected security manager settings modal on espresso station
  await page.goto(`${baseUrl}/1-espresso-station/index.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    document.body.classList.add('vault-unlocked');
    if (window.EmadSecurity && typeof window.EmadSecurity.hideAllOverlays === 'function') {
      window.EmadSecurity.hideAllOverlays();
    }
  });
  const modalOpened = await page.evaluate(() => {
    const modal = document.getElementById('emad-manager-modal');
    if (modal) {
      modal.style.display = 'flex';
      modal.classList.add('active');
      return true;
    }
    return false;
  });
  if (modalOpened) {
    totalViolations += await runAxe(page, 'Recipe: Security Manager Settings Modal');
  }

  // Also test the checklist modal on espresso station
  await page.evaluate(() => {
    const modal = document.getElementById('checklist-modal');
    if (modal) {
      modal.style.display = 'flex';
      modal.classList.add('active');
    }
  });
  totalViolations += await runAxe(page, 'Recipe: Checklist Modal');
} finally {
  await browser.close();
  server.close();
}

if (totalViolations > 0) {
  process.exit(1);
}
