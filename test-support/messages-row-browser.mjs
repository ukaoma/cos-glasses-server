/** 7.0.118 (Miles 11/30 21:4x, his IMG_1357 to IMG_1361): the Messages composer is the Sessions reply box, one row:
 * clip, the words, the tune icon (Model and Effort, and Drop behind it) and the round Send. Real WebKit, local fixture
 * responses only (nothing leaves this browser). For each Duo size and each reply height (middle, full) it measures:
 *   - one line box: clip, field, tune and Send share one top within 2 px with the field empty, and one bottom typing;
 *   - the field is at least 160 px wide and takes typing;
 *   - the placeholder fits on one line in the field;
 *   - no camera and no Drop in the row; Drop is visible after a tap on the tune icon, and a tap on it drops.
 * PLAYWRIGHT_MODULE points at an installed playwright entry; QA_SOURCE selects another checkout (a baseline);
 * QA_OUTPUT saves one picture per size; --report only prints (for a baseline that is expected to fail).
 */
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const { webkit } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = process.env.QA_SOURCE || fileURLToPath(new URL('..', import.meta.url));
const assets = path.join(root, 'server/web-control');
const base = 'http://127.0.0.1:18988';
const output = process.env.QA_OUTPUT;
const reportOnly = process.argv.includes('--report');
if (output) await mkdir(output, { recursive: true });
const now = new Date().toISOString();
const history = Array.from({ length: 6 }, (_, i) => ({ id: 't:row-' + i, kind: 'chat', status: 'completed', at: now,
  question: 'Fixture question ' + i, answer: 'A sample reply for reading. '.repeat(8), full: true }));
const fixture = {
  '/api/web-session/status': { authenticated: true, serverName: 'QA fixture' },
  '/api/health': { status: 'ok', features: { durableQueryJobs: true, cosThreadOnly: true },
    capabilities: { dropIt: { enabled: true, attachments: 5, thread: { protocol: 1, history: 1, timeline: 1 } } } },
  '/api/inbox/summary': { unread: 0, waiting: 0 },
  '/api/inbox/feed': { items: [] },
  '/api/cos-thread/history': { entries: history, newest: 'fixture0' },
  '/api/cos-thread': { mode: 'fresh' },
  '/api/agent-sessions': { sessions: [] },
  '/api/archive': { archives: [] },
  '/api/models': { options: [] },
  '/api/sessions/today/all-messages': { date: now.slice(0, 10), messages: [] },
};
const mime = { '.css': 'text/css', '.js': 'text/javascript', '.html': 'text/html', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2' };
const failures = [];
function check(ok, what) { if (!ok) { failures.push(what); if (!reportOnly) assert.fail(what); } }

async function run(size, height) {
  const browser = await webkit.launch();
  try {
    const folded = size.width < 600;
    const ctx = await browser.newContext({ viewport: size, screen: folded ? { width: 466, height: 678 } : size, isMobile: true, hasTouch: true,
      colorScheme: 'dark', serviceWorkers: 'block',
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 Version/26.1 Mobile/15E148 Safari/604.1' });
    await ctx.addInitScript((h) => {
      Object.defineProperty(window.visualViewport, 'scale', { get: () => 0.85 });   // the Duo's 85% page zoom
      try { localStorage.setItem('cos.chatDock.messages', h); } catch (_e) { /* storage is optional */ }
    }, height);
    const page = await ctx.newPage();
    const errors = [], writes = [];
    page.setDefaultTimeout(6000);
    page.on('pageerror', (e) => errors.push(e.message));
    await ctx.route('**/*', async (route) => {
      const req = route.request(), u = new URL(req.url());
      if (u.origin !== base) return route.abort('blockedbyclient');
      if (u.pathname.startsWith('/api/')) {
        if (req.method() === 'POST' && !['/api/diag/client', '/api/inbox/read', '/api/cos-thread/turn'].includes(u.pathname)) writes.push(u.pathname);
        if (u.pathname === '/api/drops' && req.method() === 'POST') return route.fulfill({ json: { ok: true, item: { id: 'fi_row', threadId: 'fi_row', kind: 'drop', line: 'x', createdAt: now } } });
        if (u.pathname === '/api/events') return route.fulfill({ status: 204 });
        return route.fulfill({ json: fixture[u.pathname] || {} });
      }
      if (!u.pathname.startsWith('/control/')) return route.fulfill({ status: 404 });
      const name = u.pathname === '/control/' ? 'index.html' : decodeURIComponent(u.pathname.slice(9));
      const file = path.resolve(assets, name);
      if (!file.startsWith(assets + path.sep)) return route.fulfill({ status: 404 });
      try { return await route.fulfill({ body: await readFile(file), contentType: mime[path.extname(file)] || 'application/octet-stream' }); }
      catch { return route.fulfill({ status: 404 }); }
    });
    await page.goto(base + '/control/#/messages/cos');
    const form = page.locator('form[data-cos-form="chat"]:visible').first();
    await form.waitFor();
    await page.waitForTimeout(600);
    const tag = size.width + 'x' + size.height + ' ' + height;
    const measure = () => form.evaluate((f) => {
      const vis = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
      const box = (el) => { const r = el.getBoundingClientRect(); return { top: Math.round(r.top * 10) / 10, bottom: Math.round(r.bottom * 10) / 10, left: Math.round(r.left), width: Math.round(r.width * 10) / 10 }; };
      const clip = [...f.querySelectorAll('.cc-attach')].filter(vis), field = f.querySelector('textarea');
      const tune = f.querySelector('[data-cos="menus"]'), send = f.querySelector('[data-cos="ask"]'), drop = f.querySelector('[data-cos="drop"]');
      const cs = getComputedStyle(field), ctx2 = document.createElement('canvas').getContext('2d');
      ctx2.font = cs.fontStyle + ' ' + cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
      const room = field.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const row = [...clip, field, tune, send].filter(vis);
      return {
        camera: [...f.querySelectorAll('.cc-camera')].filter(vis).length,
        clips: clip.length, clipLabel: clip[0] && clip[0].querySelector('input').getAttribute('aria-label'),
        accept: clip[0] && clip[0].querySelector('input').getAttribute('accept'), capture: clip[0] && clip[0].querySelector('input').hasAttribute('capture'),
        dropShown: vis(drop), tuneShown: vis(tune), sendShown: vis(send),
        tops: row.map((el) => box(el).top), bottoms: row.map((el) => box(el).bottom),
        fieldWidth: Math.round(field.getBoundingClientRect().width * 10) / 10, placeholder: field.placeholder,
        placeholderPx: Math.round(ctx2.measureText(field.placeholder).width), room: Math.round(room),
        shell: box(f), inner: Math.round(f.clientWidth - parseFloat(getComputedStyle(f).paddingLeft) - parseFloat(getComputedStyle(f).paddingRight)),
        overflow: document.documentElement.scrollWidth - innerWidth,
      };
    });
    const g = await measure();
    console.log(tag, 'empty', JSON.stringify(g));
    check(g.camera === 0, tag + ': no camera in the Messages composer');
    check(g.clips === 1, tag + ': one clip');
    check(/videos/.test(g.clipLabel || ''), tag + ': the clip says photos, videos or files');
    check(!g.capture && /video\/quicktime/.test(g.accept || '') && /image\/\*/.test(g.accept || ''), tag + ': the clip offers photos and videos (no capture)');
    check(!g.dropShown, tag + ': Drop is not in the row');
    check(g.tuneShown && g.sendShown, tag + ': tune and Send in the row');
    check(Math.max(...g.tops) - Math.min(...g.tops) <= 2, tag + ': clip, field, tune and Send share one top ' + JSON.stringify(g.tops));
    // 160 px wherever the pill has room for it beside three 44 px icons and their gaps (138 px); in a narrower pill
    // (382 px, no zoom: a 280 px row) the row stays one line and the words take the rest.
    const floor = Math.min(160, g.inner - 138);
    check(g.fieldWidth >= floor - 0.5 && g.fieldWidth >= 120, tag + ': the field is at least ' + floor + ' px (' + g.fieldWidth + ' in a ' + g.inner + ' px row)');
    if (size.width === 449 || size.width >= 951) check(g.fieldWidth >= 160, tag + ': on his Duo the field is at least 160 px (' + g.fieldWidth + ')');
    check(g.placeholderPx <= g.room, tag + ': the placeholder fits on one line (' + g.placeholderPx + ' of ' + g.room + ')');
    check(g.overflow <= 1, tag + ': no sideways scroll');
    if (output) {
      await form.evaluate((el) => el.scrollIntoView({ block: 'end', behavior: 'instant' }));
      const b = await form.boundingBox();
      const y = Math.max(0, Math.floor(b.y) - 120);
      await page.screenshot({ path: path.join(output, 'messages-row-' + size.width + 'x' + size.height + '-' + height + '.png'),
        clip: { x: 0, y, width: size.width, height: Math.min(size.height - y, Math.ceil(b.height) + 128) } });
    }
    // Typing: the words go in, and the row keeps one bottom while the field grows upward.
    const input = form.locator('textarea');
    await input.click();
    await page.keyboard.type('Check the row on the folded Duo. '.repeat(4));
    const t = await measure();
    const typed = await input.inputValue();
    console.log(tag, 'typing', JSON.stringify({ bottoms: t.bottoms, fieldWidth: t.fieldWidth, chars: typed.length }));
    check(typed.length === 132, tag + ': the field takes typing');
    check(Math.max(...t.bottoms) - Math.min(...t.bottoms) <= 2, tag + ': typing keeps one row ' + JSON.stringify(t.bottoms));
    // Drop: behind the tune icon, with its line; a tap drops (POST /api/drops).
    await input.evaluate((el) => el.blur());
    await form.locator('[data-cos="menus"]').click();
    const drop = form.locator('[data-cos="drop"]');
    const shown = await drop.isVisible();
    const words = shown ? (await drop.textContent()).trim() : '';
    const line = await form.locator('.cc-foot').textContent();
    const expanded = await form.locator('[data-cos="menus"]').getAttribute('aria-expanded');
    console.log(tag, 'menus', JSON.stringify({ shown, words, expanded, line: line.replace(/\s+/g, ' ').trim() }));
    check(shown && expanded === 'true', tag + ': Drop shows after the tune icon is tapped');
    if (output && shown) {
      await drop.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      const b = await form.boundingBox();
      const y = Math.max(0, Math.floor(b.y) - 8);
      await page.screenshot({ path: path.join(output, 'messages-menus-' + size.width + 'x' + size.height + '-' + height + '.png'),
        clip: { x: 0, y, width: size.width, height: Math.max(1, Math.min(size.height - y, Math.ceil(b.height) + 16)) } });
    }
    check(/A drop never sends anything to anyone\./.test(line), tag + ': the drop line is under it');
    if (shown) {
      await drop.click();
      await page.waitForTimeout(400);
      check(writes.includes('/api/drops'), tag + ': a tap on Drop drops ' + JSON.stringify(writes));
    }
    check(errors.length === 0, tag + ': no page errors ' + JSON.stringify(errors));
  } finally { await browser.close(); }
}

const sizes = [
  { width: 449, height: 797 },   // the folded Duo Home Screen app at his 85% Safari Page Zoom (382 x 678 points)
  { width: 1119, height: 787 },  // the open Duo Home Screen app, the COS chat beside the list
  { width: 1119, height: 820 },  // the open Duo, taller than 720
  { width: 382, height: 678 },   // 382 CSS px with no zoom (the folded points), the narrowest row
  { width: 382, height: 557 },   // Comet, folded
  { width: 951, height: 539 },   // Comet, open
  { width: 951, height: 669 },
];
for (const size of sizes) for (const h of ['middle', 'full']) await run(size, h);
console.log(failures.length ? 'FAIL ' + failures.length + '\n' + failures.join('\n') : 'PASS messages row: ' + sizes.length * 2 + ' runs');
process.exit(failures.length ? 2 : 0);
