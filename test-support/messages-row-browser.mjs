/** Messages reply box, Anand slides 3–6. Real WebKit serves local fixture responses only.
 * Checks the attachment chooser, the row at rest and while typing, Ask/Drop routing, model/effort, and collapsing a draft.
 * PLAYWRIGHT_MODULE points at an installed Playwright entry. QA_SOURCE selects a checkout or unpacked package.
 * QA_OUTPUT saves screenshots. --report collects failures for comparison with a baseline.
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
        if (req.method() === 'POST' && !['/api/diag/client', '/api/inbox/read', '/api/cos-thread/turn'].includes(u.pathname)) writes.push({ path: u.pathname, body: req.postDataJSON() });
        if (u.pathname === '/api/drops' && req.method() === 'POST') return route.fulfill({ json: { ok: true, item: { id: 'fi_row', threadId: 'fi_row', kind: 'drop', line: 'x', createdAt: now } } });
        if (u.pathname === '/api/query-jobs' && req.method() === 'POST') return route.fulfill({ json: { job: { jobId: 'fixture-job', generation: 1, status: 'completed', answer: 'Fixture answer' } } });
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
      const send = f.querySelector('[data-cos="ask"]');
      const cs = getComputedStyle(field), hint = getComputedStyle(field, '::placeholder'), ctx2 = document.createElement('canvas').getContext('2d');
      ctx2.font = hint.fontStyle + ' ' + hint.fontWeight + ' ' + hint.fontSize + ' ' + hint.fontFamily;
      const room = field.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const row = [...clip, field, send].filter(vis);
      return {
        camera: [...f.querySelectorAll('.cc-camera')].filter(vis).length,
        clips: clip.length, clipLabel: clip[0]?.innerText || '', sendShown: vis(send),
        tuneShown: vis(f.querySelector('[data-cos="menus"]')), modeInRow: vis(f.querySelector('[data-as]')),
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
    check(!g.modeInRow && !g.tuneShown && g.sendShown, tag + ': only the clip and Send flank the field');
    check(Math.max(...g.tops) - Math.min(...g.tops) <= 2, tag + ': clip, field and Send share one top ' + JSON.stringify(g.tops));
    // The two 44px controls stay usable when the field takes the remaining space.
    const floor = Math.min(160, g.inner - 96);
    check(g.fieldWidth >= floor - 0.5 && g.fieldWidth >= 120, tag + ': the field stays wide enough to type (' + g.fieldWidth + ' px)');
    check(g.placeholderPx <= g.room + 1, tag + ': "' + g.placeholder + '" fits on one line (' + g.placeholderPx + ' of ' + g.room + ')');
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
    await input.blur();
    const clip = form.getByRole('button', { name: /attach photos/i });
    check(await clip.count() === 1, tag + ': clip opens an attachment menu');
    if (await clip.count()) {
      await clip.click();
      const menu = form.locator('[data-clip-menu]:visible');
      check(await menu.count() === 1, tag + ': chooser opens above the clip');
      if (await menu.count()) {
        const choices = await menu.locator('input[type=file]').evaluateAll(inputs => inputs.map(i => ({
          label: i.getAttribute('aria-label'), accept: i.accept, capture: i.getAttribute('capture'),
        })));
        check(choices.length === 3 && choices[0].label === 'Take a photo' && choices[0].capture === 'environment', tag + ': capture is available inside the clip');
        check(choices[1]?.label === 'Choose a photo' && !choices[1].capture && choices[1].accept.includes('video/quicktime'), tag + ': photo library also accepts video');
        check(choices[2]?.label === 'Choose a file' && !choices[2].capture && choices[2].accept.includes('.pdf'), tag + ': file chooser accepts documents');
        if (output) await page.screenshot({ path: path.join(output, 'messages-menus-' + size.width + 'x' + size.height + '-' + height + '.png') });
        await page.keyboard.press('Escape');
        check(!(await menu.count()) && await input.inputValue() === typed, tag + ': dismissing attachments preserves the draft');
      }
    }

    const dock = form.locator('..');
    const mode = dock.getByRole('group', { name: 'Send as' });
    const drop = mode.getByRole('button', { name: 'Drop', exact: true });
    const ask = mode.getByRole('button', { name: 'Ask', exact: true });
    const model = dock.getByRole('combobox', { name: 'Model for Ask' });
    const effort = dock.getByRole('combobox', { name: 'Effort for Ask' });
    const controlsVisible = await drop.isVisible() && await ask.isVisible() && await model.isVisible() && await effort.isVisible();
    check(controlsVisible, tag + ': Ask, Drop, model and effort are visible below the field');
    if (controlsVisible) {
      const [formBox, d, m, e] = await Promise.all([form, drop, model, effort].map(el => el.boundingBox()));
      const middle = b => b.y + b.height / 2;
      check(d.y >= formBox.y + formBox.height - 2 && Math.abs(middle(d) - middle(m)) < 3 && Math.abs(middle(m) - middle(e)) < 3 &&
        d.x + d.width <= m.x + 2 && m.x + m.width <= e.x + 2, tag + ': mode and both pickers fit the line under the box');
      check(/never sends anything to anyone|not sent to anyone/i.test((await drop.getAttribute('title')) || ''), tag + ': Drop explains that it sends nothing to anyone');
      const grip = form.locator('[data-chat-divider]');
      await grip.press('Home');
      check(!(await mode.isVisible()) && !(await input.isVisible()), tag + ': conversation-only hides both the field and its controls');
      await grip.press(height === 'full' ? 'End' : 'ArrowUp');
      check(await input.inputValue() === typed, tag + ': bringing the composer back retains the draft');
      await model.selectOption('sonnet');
      await effort.selectOption('high');
      const send = form.locator('[data-cos="ask"]');
      await drop.click();
      check(await drop.getAttribute('aria-pressed') === 'true' && !writes.length, tag + ': choosing Drop retains the words until Send');
      await send.click();
      await page.waitForFunction(() => document.querySelector('[data-cos-form="chat"] textarea')?.value === '');
      await input.fill('Ask only: ' + tag);
      await ask.click();
      await send.click();
      await page.waitForFunction(() => document.querySelector('[data-cos-form="chat"] textarea')?.value === '');
      const drops = writes.filter(w => w.path === '/api/drops'), jobs = writes.filter(w => w.path === '/api/query-jobs');
      check(drops.length === 1 && drops[0].body.text === typed.trim(), tag + ': Send in Drop mode files the draft exactly once');
      check(jobs.length === 1 && jobs[0].body.query === 'Ask only: ' + tag && jobs[0].body.model === 'sonnet' &&
        jobs[0].body.effort === 'high', tag + ': Send in Ask mode submits one question with the selected model and effort');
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
