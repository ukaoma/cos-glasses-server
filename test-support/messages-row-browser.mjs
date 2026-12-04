/** Messages reply box, Anand slides 3–6. Real WebKit serves local fixture responses only.
 * Checks native attachment selection, photo staging, single- and multi-line drafts, resizing, Ask/Drop routing and queued answers.
 * PLAYWRIGHT_MODULE points at an installed Playwright entry. QA_SOURCE selects a checkout or unpacked package.
 * --photo-tray checks six and ten staged photos, including retry, preview and removal.
 * --keyboard-viewport checks the folded and split-screen keyboards against the measured Duo viewport.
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

// The phone reported 380px visible at offset 407 at 85% page zoom. Safari can
// retain the layout viewport or shrink innerHeight when its keyboard appears.
function installKeyboardViewport({height, shrink}) {
  window.testKeyboardOpen = false;
  Object.defineProperties(visualViewport, {
    height: { get: () => window.testKeyboardOpen ? 380 : height },
    offsetTop: { get: () => window.testKeyboardOpen ? 407 : 0 },
  });
  Object.defineProperty(window, 'innerHeight', { get: () => window.testKeyboardOpen && shrink ? 380 : height });
}
function showKeyboard(open) {
  window.testKeyboardOpen = open;
  visualViewport.dispatchEvent(new Event('resize'));
  visualViewport.dispatchEvent(new Event('scroll'));
  window.dispatchEvent(new Event('resize'));
}
async function verifyKeyboard(page, form, size, options) {
  if (options.fullscreen) await page.locator('#navbar').getByRole('button', {name:'Full screen', exact:true}).click();
  const field = form.locator('textarea');
  const tag = [size.width, options.fullscreen ? 'fullscreen' : 'normal', options.shrink ? 'shrunk' : 'retained'].join('-');
  const draft = 'Please confirm that the draft stays above the keyboard as these notes grow. '.repeat(12);
  await field.fill(draft);
  const closedHeight = (await field.boundingBox()).height;
  await field.focus();
  await page.evaluate(showKeyboard, true);
  await page.waitForFunction(() => document.documentElement.classList.contains('kb-chat'));
  // On the folded reader the workspace owns scrolling. Read back while typing
  // by moving the nearest answer to the top of the visible transcript area.
  if (size.width < 600) await page.evaluate(() => {
    const feed = document.querySelector('[data-cos-feed]'), workspace = document.querySelector('#workspace');
    const x = feed.getBoundingClientRect().left + feed.clientWidth / 2;
    const viewport = window.visualViewport;
    let y = viewport.offsetTop;
    while (y < viewport.offsetTop + viewport.height && !feed.contains(document.elementFromPoint(x, y))) y++;
    const answers = [...feed.querySelectorAll('.cc-answer')];
    const closest = answers.reduce((a, b) => Math.abs(a.getBoundingClientRect().top - y) < Math.abs(b.getBoundingClientRect().top - y) ? a : b);
    workspace.scrollTop += Math.round(closest.getBoundingClientRect().top - y) - 2;
  });
  const measured = await form.evaluate(f => {
    const top = visualViewport.offsetTop, bottom = top + visualViewport.height;
    const hit = (el, rect) => el.contains(document.elementFromPoint((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2));
    const inside = rect => rect.width > 0 && rect.height > 0 && rect.top >= top - 1 && rect.bottom <= bottom + 1;
    const controls = {};
    for (const [name, selector] of Object.entries({draft:'textarea', send:'[data-cos="ask"]',
      ask:'[data-as="ask"]', drop:'[data-as="drop"]', model:'[data-cos-model]', effort:'[data-cos-effort]'})) {
      const node = f.parentElement.querySelector(selector);
      controls[name] = node && inside(node.getBoundingClientRect()) && hit(node, node.getBoundingClientRect());
    }
    const feed = document.querySelector('[data-cos-feed]'), feedRect = feed.getBoundingClientRect();
    let visibleLines = 0;
    for (const answer of feed.querySelectorAll('.cc-answer')) {
      const range = document.createRange();
      range.selectNodeContents(answer);
      const lines = [...range.getClientRects()].filter(rect => inside(rect) && rect.top >= feedRect.top - 1 &&
        rect.bottom <= feedRect.bottom + 1 && hit(answer, rect));
      visibleLines = Math.max(visibleLines, new Set(lines.map(rect => Math.round(rect.top))).size);
    }
    return {controls, visibleLines, feedHeight:feedRect.height, fieldHeight:f.querySelector('textarea').getBoundingClientRect().height};
  });
  console.log(JSON.stringify({tag, closedHeight, ...measured}));
  if (output) await page.screenshot({ path:path.join(output, 'keyboard-' + tag + '.png'), clip:{x:0, y:407, width:size.width, height:380} });
  check(Object.values(measured.controls).every(Boolean), tag + ': draft, Send, Ask/Drop, model and effort are reachable');
  check(measured.visibleLines >= 2, tag + ': two complete lines of an answer remain readable');
  await field.blur();
  await page.evaluate(showKeyboard, false);
  await page.waitForFunction(() => !document.documentElement.classList.contains('kb-up'));
  check(Math.abs((await field.boundingBox()).height - closedHeight) <= 1 && await field.inputValue() === draft,
    tag + ': dismissing the keyboard restores the expanded field and preserves the entire draft');
}

async function verifyPhotoTray(page, form, size, count, writes) {
  const field = form.locator('textarea');
  const tray = form.locator('[data-cos-chips]');
  const clip = form.getByRole('button', {name:/attach photos/i});
  const tag = size.width + '-' + count + '-' + await form.getAttribute('data-chat-size');
  await field.fill('Review these photos ' + tag);
  const payloads = await page.evaluate(n => Array.from({length:n}, (_, i) => {
    const canvas = document.createElement('canvas');
    canvas.width = 80; canvas.height = 60;
    const context = canvas.getContext('2d');
    context.fillStyle = 'hsl(' + i * 31 + ' 80% 50%)'; context.fillRect(0, 0, 80, 60);
    return canvas.toDataURL('image/png').split(',')[1];
  }), count);
  const files = payloads.map((data, i) => ({name:'photo-' + i + '.png', mimeType:'image/png', buffer:Buffer.from(data, 'base64')}));
  async function choose(photos) {
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), clip.click()]);
    await picker.setFiles(photos);
  }
  const waitReady = () => page.waitForFunction(n => [...document.querySelectorAll('[data-cos-chips] .ready img')]
    .filter(img => img.naturalWidth > 0).length === n, count);
  await choose(files);
  const failed = tray.locator('.failed');
  const retry = failed.getByRole('button', {name:'Retry'});
  await retry.click();
  await waitReady();
  await tray.evaluate(el => { el.scrollTop = 0; });
  const first = tray.locator('.ready').first();
  await first.locator('.cc-image-trigger').tap();
  await page.locator('#attachment-image-dialog[open]').waitFor();
  check(await page.locator('#attachment-image-full').evaluate(img => img.naturalWidth > 0), tag + ': the thumbnail opens a photo');
  await page.locator('#attachment-image-close').click();
  await page.locator('#attachment-image-dialog[open]').waitFor({state:'hidden'});
  const last = tray.locator('.ready').last();
  await last.locator('.cc-chip-x').tap();
  check(await tray.locator('.ready').count() === count - 1 && await form.locator('[data-cos-file-count]').textContent() === (count - 1) + ' photos', tag + ': remove updates the visible count');
  await choose([files[count - 1]]);
  await waitReady();
  for (const open of [false, true]) {
    if (open) {
      await field.focus();
      await page.evaluate(showKeyboard, true);
      await page.waitForFunction(() => document.documentElement.classList.contains('kb-chat'));
    }
    const geometry = await form.evaluate(f => {
      const box = f.querySelector('[data-cos-chips]'), feed = document.querySelector('[data-cos-feed]');
      const chips = [...box.querySelectorAll('.ready')].map(el => el.getBoundingClientRect());
      const v = visualViewport, feedBox = feed.getBoundingClientRect(), x = (feedBox.left + feedBox.right) / 2;
      let readable = 0;
      for (let y = v.offsetTop + 2; y < v.offsetTop + v.height; y += 4) {
        if (feed.contains(document.elementFromPoint(x, y))) readable += 4;
      }
      const reachable = sel => {
        const node = f.parentElement.querySelector(sel), r = node.getBoundingClientRect();
        return r.top >= v.offsetTop - 1 && r.bottom <= v.offsetTop + v.height + 1 &&
          node.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      };
      const label = f.querySelector('[data-cos-file-count]');
      return {label:label?.textContent || '', labelVisible:Boolean(label && !label.hidden && reachable('[data-cos-file-count]')),
        height:box.offsetHeight, scroll:box.scrollHeight - box.clientHeight, count:chips.length,
        rows:new Set(chips.map(c => c.top)).size, tile:chips[0].width, tileHeight:chips[0].height,
        usableThread:readable, controls:['[data-chat-divider]','textarea','[data-cos="ask"]','[data-as="ask"]','[data-as="drop"]',
          '[data-cos-model]','[data-cos-effort]'].map(reachable)};
    });
    console.log(JSON.stringify({tag, keyboard:open, ...geometry}));
    check(geometry.labelVisible && geometry.label === count + ' photos', tag + ': the count is readable without scrolling');
    check(geometry.height <= 76 && geometry.tile === 56 && geometry.tileHeight === 56, tag + ': scrolling photo tiles fit one row');
    check(geometry.rows < count, tag + ': multiple photos share a row');
    if (geometry.rows > 1) check(geometry.scroll > 0 && await tray.evaluate(el => {
      el.scrollTop = el.scrollHeight; return el.scrollTop > 0;
    }), tag + ': the remaining rows can be scrolled into view');
    check(geometry.usableThread >= 40 && geometry.controls.every(Boolean), tag + ': chat, draft and controls stay available');
    if (output) await page.screenshot({path:path.join(output, 'photos-' + tag + (open ? '-keyboard' : '') + '.png'),
      clip:{x:0, y:open ? 407 : 0, width:size.width, height:open ? 380 : size.height}});
  }
  await form.locator('[data-cos="ask"]').tap();
  await page.waitForFunction(() => document.querySelector('[data-cos-form="chat"] textarea')?.value === '');
  const ids = writes.filter(w => w.path === '/api/query-jobs').map(w => w.body.attachmentIds);
  assert.deepEqual(ids, [files.map(f => f.name)], tag + ': the one request carries all six or ten distinct images');
  check(await tray.locator('[data-chip]').count() === 0 && await form.locator('[data-cos-file-count]').isHidden(), tag + ': sent photos and their count clear');
}

async function run(size, height, keyboard) {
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
    if (keyboard) await ctx.addInitScript(installKeyboardViewport, {height:size.height, shrink:keyboard.shrink});
    const page = await ctx.newPage();
    const errors = [], writes = [];
    let failPhoto = Boolean(keyboard?.photoCount);
    page.setDefaultTimeout(6000);
    page.on('pageerror', (e) => errors.push(e.message));
    await ctx.route('**/*', async (route) => {
      const req = route.request(), u = new URL(req.url());
      if ((u.protocol === 'blob:' && u.origin === base) || u.protocol === 'data:') return route.continue();
      if (u.origin !== base) return route.abort('blockedbyclient');
      if (u.pathname.startsWith('/api/')) {
        if (u.pathname === '/api/media' && req.method() === 'POST') {
          const label = req.postDataJSON().images[0].label;
          if (failPhoto && label === 'photo-1.png') {
            failPhoto = false;
            return route.fulfill({status:503, json:{error:'Fixture upload unavailable'}});
          }
          return route.fulfill({json:{attachments:[{id:keyboard?.photoCount ? label : 'fixture-photo',kind:'photo'}]}});
        }
        if (u.pathname === '/api/query-jobs/fixture-job') return route.fulfill({json:{job:{jobId:'fixture-job',generation:1,status:'completed',response:'Fixture answer'}}});
        if (req.method() === 'POST' && !['/api/diag/client', '/api/inbox/read', '/api/cos-thread/turn'].includes(u.pathname)) writes.push({ path: u.pathname, body: req.postDataJSON() });
        if (u.pathname === '/api/drops' && req.method() === 'POST') return route.fulfill({ json: { ok: true, item: { id: 'fi_row', threadId: 'fi_row', kind: 'drop', line: 'x', createdAt: now } } });
        if (u.pathname === '/api/query-jobs' && req.method() === 'POST') return route.fulfill({ json: { job: { jobId: 'fixture-job', generation: 1, status: 'queued' } } });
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
    // Select the actual editor size after the page starts; a restored route can initially reset it.
    const handle = form.locator('[data-chat-divider]');
    await handle.press(height === 'full' ? 'End' : 'Home');
    if (height === 'middle') await handle.press('ArrowUp');
    check(await form.getAttribute('data-chat-size') === height, 'Editor restored to '+height);
    if (keyboard?.photoCount) return await verifyPhotoTray(page, form, size, keyboard.photoCount, writes);
    if (keyboard) return await verifyKeyboard(page, form, size, keyboard);
    if (size.width >= 860 && height === 'full') {
      await page.locator('#navbar').getByRole('button', {name:'Full screen',exact:true}).click();
      check(!(await page.locator('#msg-left').isVisible()), 'Full screen hides the inbox');
    }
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
        clips: clip.length, clipLabel: clip[0]?.getAttribute('aria-label') || clip[0]?.innerText || '', sendShown: vis(send),
        tuneShown: vis(f.querySelector('[data-cos="menus"]')), modeInRow: vis(f.querySelector('[data-as]')),
        tops: row.map((el) => box(el).top), bottoms: row.map((el) => box(el).bottom),
        fieldWidth: Math.round(field.getBoundingClientRect().width * 10) / 10, placeholder: field.placeholder,
        placeholderPx: Math.round(ctx2.measureText(field.placeholder).width), room: Math.round(room),
        entry: box(f.querySelector('.cc-entry') || f), grip: box(f.querySelector('[data-chat-divider]')),
        field: box(field), draftOverflow: field.scrollWidth - field.clientWidth,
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
    check(g.grip.bottom <= g.entry.top + 1, tag + ': the resize handle sits outside the input pill');
    check(Math.max(...g.bottoms) - Math.min(...g.bottoms) <= 2, tag + ': clip, field and Send share one bottom');
    if (height === 'middle') check(g.entry.bottom - g.entry.top <= 58 && g.field.bottom - g.field.top <= 46, tag + ': the empty draft is one line');
    else check(g.field.bottom - g.field.top > 46 && g.shell.bottom - g.shell.top < g.grip.bottom - g.grip.top + 180, tag + ': the expanded field adds writing space and leaves room for the conversation');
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
    await input.fill('Yes');
    const short = await measure();
    check(short.field.bottom - short.field.top <= g.field.bottom - g.field.top + 1, tag + ': short text stays in one line');
    await input.fill('A'.repeat(420));
    const long = await measure();
    check(long.draftOverflow <= 2 && long.field.bottom - long.field.top > 46, tag + ': a long string wraps inside a growing field');
    await input.fill('');
    await page.keyboard.type('Check the row on the folded Duo. '.repeat(4));
    const t = await measure();
    const typed = await input.inputValue();
    console.log(tag, 'typing', JSON.stringify({ bottoms: t.bottoms, fieldWidth: t.fieldWidth, chars: typed.length }));
    check(typed.length === 132, tag + ': the field takes typing');
    check(Math.max(...t.bottoms) - Math.min(...t.bottoms) <= 2, tag + ': typing keeps one row ' + JSON.stringify(t.bottoms));
    await input.blur();
    const clip = form.getByRole('button', { name: /attach photos/i });
    const choose = async () => {
      const [chooser] = await Promise.all([page.waitForEvent('filechooser', {timeout:2500}), clip.click()]);
      return chooser;
    };
    check(await clip.count() === 1, tag + ': one accessible attachment button');
    const chooser = await choose();
    check(chooser.isMultiple(), tag + ': one tap opens the native multi-file picker');
    check(await form.locator('[data-clip-menu]:visible').count() === 0, tag + ': no intermediate app menu');
    await chooser.setFiles([]);
    check(await input.inputValue() === typed, tag + ': dismissing attachments preserves the draft');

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
      const photoCase = size.width === 382 && size.height === 557 && height === 'middle' || size.width === 951 && size.height === 669 && height === 'full';
      if (photoCase) {
        const photo = await choose();
        const png = await page.evaluate(() => document.createElement('canvas').toDataURL('image/png').split(',')[1]);
        await photo.setFiles({name:'sample.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')});
        const chip = form.locator('[data-chip].ready'), thumbnail = chip.locator('img');
        await thumbnail.waitFor();
        await page.waitForFunction(() => document.querySelector('[data-chip].ready img')?.naturalWidth > 0);
        const [tile, row] = await Promise.all([chip.boundingBox(), input.boundingBox()]);
        check(tile.y + tile.height <= row.y + 1, tag + ': photo preview fits above the writing row');
        check(await input.inputValue() === 'Ask only: ' + tag, tag + ': staging a photo preserves the draft');
      }
      await send.click();
      await page.waitForFunction(() => document.querySelector('[data-cos-form="chat"] textarea')?.value === '');
      await page.waitForFunction(() => [...document.querySelectorAll('[data-ask-body]')].some(b => b.textContent.includes('Fixture answer')), null, {timeout:10000});
      check(await form.locator('[data-chip]').count() === 0, tag + ': sent chips leave the draft');
      const drops = writes.filter(w => w.path === '/api/drops'), jobs = writes.filter(w => w.path === '/api/query-jobs');
      check(drops.length === 1 && drops[0].body.text === typed.trim(), tag + ': Send in Drop mode files the draft exactly once');
      check(jobs.length === 1 && jobs[0].body.query === 'Ask only: ' + tag && jobs[0].body.model === 'sonnet' &&
        jobs[0].body.effort === 'high' && (!photoCase || jobs[0].body.attachmentIds?.includes('fixture-photo')), tag + ': Send in Ask mode submits one question with the selected model and effort');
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
let count = 0;
if (process.argv.includes('--photo-tray')) {
  for (const size of [{width:382, height:797}, {width:449, height:797}, {width:548, height:797}, {width:1119, height:787}]) {
    for (const height of ['middle','full']) for (const photoCount of [6,10]) {
      await run(size, height, {photoCount, shrink:true});
      count++;
    }
  }
} else if (process.argv.includes('--keyboard-viewport')) {
  for (const size of [{width:548, height:797}, {width:1119, height:787}]) {
    for (const fullscreen of (size.width >= 860 ? [false, true] : [false])) for (const shrink of [true, false]) {
      await run(size, 'full', {fullscreen, shrink});
      count++;
    }
  }
} else {
  for (const size of sizes) for (const h of ['middle', 'full']) { await run(size, h); count++; }
}
console.log(failures.length ? 'FAIL ' + failures.length + '\n' + failures.join('\n') : 'PASS messages row: ' + count + ' runs');
process.exit(failures.length ? 2 : 0);
