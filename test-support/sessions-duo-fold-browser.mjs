// Exercise an open Sessions reader across successive folds without reloading the app.
// Run with PLAYWRIGHT_MODULE pointing to an installed playwright/test entry if needed.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';

const { chromium, webkit } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright/test');
const assets = new URL('../server/web-control/', import.meta.url);
const origin = 'https://studio.fixture.ts.net:3143';
const signerOrigin = 'https://studio.fixture.ts.net:3144';
const session = { id: 'fold-fixture', provider: 'claude', title: 'Duo fold test',
  recent_turns: [{ role: 'assistant', text: 'Transcript line. '.repeat(800) }] };
const responses = {
  '/api/web-session/status': { authenticated: true, serverName: 'Fixture' },
  '/api/health': { status: 'ok', threadTurnAttachments: 5, threadTurnFileBytes: 67108864 },
  '/api/agent-sessions': { sessions: [session] },
  '/api/agent-sessions/claude/fold-fixture': session,
};
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml' };
const transitions = [
  // CSS viewport width and height, window.innerHeight, visualViewport.height, keyboard up.
  [1119, 787, 691, 691, false],
  [548, 798, 798, -33554432, false],
  [787, 1119, 1005, 1005, false],
  [1119, 787, 691, -96.48, false],
  [548, 798, 798, 380, true],
  [548, 798, 798, 798, false],
];

for (const engine of [webkit, chromium]) {
  const browser = await engine.launch(engine === chromium ? { channel: 'chrome' } : {});
  try {
    const context = await browser.newContext({
      hasTouch: true, isMobile: true, serviceWorkers: 'block', viewport: { width: 1119, height: 787 },
    });
    await context.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
    const submissions = [];
    const submittedFiles = [];
    const attachmentId = 'm_0123456789abcdef01234567';
    const handoffs = [];
    let signedMessages = false;
    let fileReceiptPhase = 'draft';
    let busyFileSession = true;
    let uploads = 0;
    let probes = 0;
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin === signerOrigin) return route.fulfill({ contentType: 'text/plain', body: 'Fixture signer' });
      if (url.origin !== origin) return route.abort();
      if (signedMessages && url.pathname === '/api/health') return route.fulfill({ json: { ...responses['/api/health'], webKeySigner: 1 } });
      if (signedMessages && url.pathname === '/api/web-key/status') return route.fulfill({ json: { ok: true, activeKeys: 1 } });
      if (signedMessages && url.pathname === '/api/web-key/handoff') {
        handoffs.push(route.request().postDataJSON());
        if (handoffs.length === 1) {
          return route.fulfill({ status: 409, json: { error: 'native_thread_changed', revision: 'a'.repeat(32) } });
        }
        return route.fulfill({ status: 201, json: { ok: true, signerUrl: signerOrigin + '/#h=' + 'a'.repeat(24), returnTag: 'b'.repeat(24) } });
      }
      if (url.pathname === '/api/media/file') {
        uploads++;
        assert.equal(route.request().headers()['x-cos-filename'], 'review.png');
        return route.fulfill({ status: 201, json: { attachment: { id: attachmentId } } });
      }
      if (url.pathname.endsWith('/attachability')) {
        probes++;
        const queue = url.pathname.includes('/codex/');
        return route.fulfill({ json: { attachable: true, ownerCount: signedMessages ? 0 : 1, ...(queue && busyFileSession ? { delivery: 'codex_queue' } : {}) } });
      }
      if (url.pathname.endsWith('/attach') && route.request().method() === 'POST') {
        return route.fulfill({ status: 201, json: { attached: true, bindingId: 'fixture', epoch: 1 } });
      }
      if (url.pathname === '/api/agent-sessions/bindings/fixture/turns' && route.request().method() === 'POST') {
        const turn = route.request().postDataJSON();
        submissions.push(turn.prompt);
        submittedFiles.push(turn.attachmentIds || []);
        return route.fulfill({ json: { outcome: 'queued' } });
      }
      if (url.pathname === '/api/agent-sessions/codex/fold-fixture/queued-turns') {
        const turns = fileReceiptPhase === 'queued' ? [{ owner: 'codex', status: 'waiting', position: 0,
          preview: 'Queue once', attachmentNames: ['review.png'] }] : [];
        return route.fulfill({ json: { turns } });
      }
      if (url.pathname === '/api/agent-sessions/codex/fold-fixture') {
        return route.fulfill({ json: { ...session, provider: 'codex', recent_turns: fileReceiptPhase === 'delivered'
          ? [{ role: 'user', text: 'Queue once', receivedFiles: ['review.png'] }] : session.recent_turns } });
      }
      if (url.pathname.startsWith('/api/')) return route.fulfill({ json: responses[url.pathname] || {} });
      if (!url.pathname.startsWith('/control/')) return route.fulfill({ status: 404 });
      const file = url.pathname.slice('/control/'.length) || 'index.html';
      try {
        return await route.fulfill({ body: await readFile(new URL(file, assets)), contentType: mime[extname(file)] });
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return route.fulfill({ status: 404 });
      }
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(origin + '/control/#/sessions/claude/fold-fixture');
    const field = page.locator('#session-input');
    // iOS chooses the native status-bar area at Home Screen launch, before any page CSS runs.
    // Desktop browser emulation can test the document contract and the layout inside the viewport separately.
    assert.equal(await page.locator('meta[name="apple-mobile-web-app-capable"]').getAttribute('content'), 'yes');
    assert.equal(await page.locator('meta[name="apple-mobile-web-app-status-bar-style"]').getAttribute('content'),
      'black-translucent', 'Allow the Home Screen window to extend behind the status bar');
    // Replay a folded launch followed by a full-height unfold, including the right/bottom system insets.
    await page.setViewportSize({ width: 548, height: 798 });
    await page.setViewportSize({ width: 1119, height: 787 });
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--safe-right', '84px');
      document.documentElement.style.setProperty('--safe-bottom', '34px');
    });
    for (const action of ['Hide list', 'Show list']) {
      const toggle = page.getByRole('button', { name: action, exact: true });
      await toggle.waitFor({ state: 'visible' });
      const bounds = await page.evaluate(() => {
        const rect = selector => document.querySelector(selector).getBoundingClientRect();
        return { backTop: rect('#nav-back').top, readerRight: rect('#session-reader').right,
          composerBottom: rect('#session-input').bottom, windowWidth: innerWidth, windowHeight: innerHeight };
      });
      assert.ok(bounds.backTop >= -1 && bounds.backTop < 44, JSON.stringify(bounds));
      assert.ok(bounds.readerRight <= bounds.windowWidth - 84, JSON.stringify(bounds));
      assert.ok(bounds.composerBottom > bounds.windowHeight - 96 && bounds.composerBottom <= bounds.windowHeight - 34,
        JSON.stringify(bounds));
      await toggle.tap();
    }
    await page.evaluate(() => {
      document.documentElement.style.removeProperty('--safe-right');
      document.documentElement.style.removeProperty('--safe-bottom');
    });
    await page.getByRole('button', { name: 'Show all actions' }).click();
    const copy = page.locator('#session-form [data-sx="copy-session"]');
    const copyNote = page.locator('#session-form [data-copy-note]');
    await page.setViewportSize({ width: 548, height: 798 });
    // Hold the browser write open and exercise denial without touching the tester's clipboard.
    await page.evaluate(() => {
      window.copyWrites = [];
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        writeText(text) {
          window.copyWrites.push(text);
          return new Promise((resolve, reject) => { window.finishCopy = ok => ok ? resolve() : reject(new Error('Blocked')); });
        },
      } });
      document.execCommand = () => false;
    });
    await copy.tap();
    assert.equal(await copy.textContent(), 'Copying…');
    await page.evaluate(() => window.finishCopy(false));
    await page.getByRole('button', { name: 'Retry copy' }).waitFor();
    assert.match(await copyNote.textContent(), /Clipboard write failed/);
    await copy.tap();
    await page.evaluate(() => window.finishCopy(true));
    await page.getByRole('button', { name: '✓ Copied' }).waitFor();
    assert.equal(await copyNote.textContent(), 'Session context copied to clipboard.');
    assert.ok(await copyNote.isVisible());
    const writes = await page.evaluate(() => window.copyWrites);
    assert.equal(writes.length, 2);
    assert.equal(writes[0], writes[1]);
    assert.ok(writes[1].includes('Transcript line.'));
    await page.evaluate(() => { delete navigator.clipboard; delete document.execCommand; });
    const draft = 'Keep this draft through every fold.';
    await field.fill(draft);
    for (let cycle = 0; cycle < 8; cycle++) {
      for (const [width, height, inner, visual, typing] of transitions) {
        await page.setViewportSize({ width, height });
        await page.evaluate(async ([inner, visual, typing]) => {
          Object.defineProperty(window, 'innerHeight', { value: inner, configurable: true });
          Object.defineProperty(visualViewport, 'height', { value: visual, configurable: true });
          const field = document.getElementById('session-input');
          if (typing) field.focus(); else field.blur();
          visualViewport.dispatchEvent(new Event('resize'));
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        }, [inner, visual, typing]);
        const limit = visual > 0 ? visual : inner;
        for (const id of ['session-input', 'session-send']) {
          const rect = await page.locator('#' + id).evaluate(el => {
            const box = el.getBoundingClientRect();
            const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
            return { reachable: el.contains(hit), top: box.top, bottom: box.bottom };
          });
          assert.ok(rect.reachable && rect.top >= 0 && rect.bottom <= limit + 1,
            JSON.stringify({ engine: engine.name(), cycle, width, height, limit, id, rect }));
        }
        assert.equal(await field.inputValue(), draft);
      }
    }
    assert.ok(probes > 0);
    await field.focus();
    await page.evaluate(() => {
      Object.defineProperty(visualViewport, 'height', { value: 284, configurable: true });
      visualViewport.dispatchEvent(new Event('resize'));
    });
    // Tap Send from the short keyboard viewport. The first tap must show the decision without delivering anything.
    await page.locator('#session-send').tap();
    const confirm = page.getByRole('button', { name: 'Send anyway', exact: true });
    const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
    await confirm.waitFor({ state: 'visible' });
    for (const [width, height, visible] of [[548, 798, 284], [1119, 787, 691], [548, 798, 380], [548, 798, 284]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(async visible => {
        Object.defineProperty(visualViewport, 'height', { value: visible, configurable: true });
        visualViewport.dispatchEvent(new Event('resize'));
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      }, visible);
      for (const button of [confirm, cancel]) {
        const reachable = await button.evaluate((el, visible) => {
          const r = el.getBoundingClientRect();
          return r.top >= 0 && r.bottom <= visible && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        }, visible);
        assert.ok(reachable, 'Visible decision without scrolling: ' + await button.textContent());
      }
    }
    assert.deepEqual(submissions, []);
    await cancel.click();
    assert.equal(await field.inputValue(), draft);
    await page.locator('#session-send').click();
    await confirm.click();
    await page.waitForFunction(() => document.getElementById('session-input').value === '');
    assert.deepEqual(submissions, [draft]);

    await Promise.all([page.waitForResponse(res => res.url().includes('/codex/fold-fixture/attachability')),
      page.goto(origin + '/control/#/sessions/codex/fold-fixture')]);
    await field.fill('Queue once');
    const clip = page.locator('#session-clip [data-clip-open]');
    for (const width of [449, 1119]) {
      await page.setViewportSize({ width, height: 798 });
      await field.focus();
      await page.evaluate(async () => {
        Object.defineProperty(window, 'innerHeight', { value: 798, configurable: true });
        Object.defineProperty(visualViewport, 'height', { value: 380, configurable: true });
        visualViewport.dispatchEvent(new Event('resize'));
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      assert.ok(await clip.evaluate(el => {
        const r = el.getBoundingClientRect();
        return r.width >= 44 && r.height >= 44 && r.bottom <= 381 &&
          el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      }), 'Keyboard-open paperclip receives taps at width ' + width);
      const [picker] = await Promise.all([page.waitForEvent('filechooser'), clip.tap()]);
      assert.equal(picker.isMultiple(), true);
      await picker.setFiles([]);
    }
    signedMessages = true;
    await page.reload();
    await page.getByRole('button', { name: /Queue with passkey/ }).waitFor();
    await field.fill('Queue once');
    // Playwright normally ties screen dimensions to setViewportSize; the Duo retains its physical folded dimensions.
    await page.evaluate(() => Object.defineProperties(screen, {
      width: { configurable: true, value: 466 }, height: { configurable: true, value: 678 },
    }));
    // The folded rail and open navigation bar use the same native picker on the original tap.
    await page.setViewportSize({ width: 449, height: 798 });
    const [foldedPicker] = await Promise.all([page.waitForEvent('filechooser'), page.locator('#rail-attach').tap()]);
    await foldedPicker.setFiles([]);
    await page.setViewportSize({ width: 1119, height: 787 });
    const navAttach = page.locator('#nav-session-actions [data-rail-act="attach"]');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), navAttach.tap()]);
    await chooser.setFiles({ name: 'review.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yafkAAAAASUVORK5CYII=', 'base64') });
    await page.locator('#session-files .cc-chip.ready').waitFor();
    await page.getByRole('button', { name: 'Queue with file', exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: /Queue with passkey/ }).isVisible(), false);
    const away = await context.newPage();
    await away.bringToFront();
    await page.setViewportSize({ width: 1119, height: 787 });
    await page.bringToFront();
    await away.close();
    await page.reload();
    await page.locator('#session-files .cc-chip.ready').waitFor();
    assert.equal(await field.inputValue(), 'Queue once');
    assert.equal(uploads, 1);
    busyFileSession = false;
    await page.reload();
    await page.getByRole('button', { name: 'Send with file', exact: true }).waitFor();
    busyFileSession = true;
    await page.reload();
    await page.getByRole('button', { name: 'Queue with file', exact: true }).waitFor();
    await page.getByText('Delivers when the current turn ends.', {exact:true}).waitFor();
    fileReceiptPhase = 'queued';
    await page.locator('#session-send').click();
    await page.waitForFunction(() => document.getElementById('session-input').value === '');
    assert.deepEqual(submissions, [draft, 'Queue once']);
    assert.equal(await confirm.count(), 0);
    assert.deepEqual(submittedFiles, [[], [attachmentId]]);
    await page.reload();
    await page.locator('#session-queue').getByText('review.png', {exact:true}).waitFor();
    assert.equal(await page.getByText('Delivered · review.png', {exact:true}).count(), 0);
    assert.equal(await page.locator('#session-files .cc-chip.ready').count(), 0);
    fileReceiptPhase = 'delivered';
    await page.reload();
    await page.locator('#session-turns').getByText('Delivered · review.png', {exact:true}).waitFor();
    assert.equal(uploads, 1);
    // Start a fresh reader so it learns the enrolled-phone capability during normal boot.
    signedMessages = true;
    await page.goto('about:blank');
    await page.setViewportSize({ width: 449, height: 798 });
    await page.goto(origin + '/control/#/sessions/claude/fold-fixture');
    const message = 'Keep this passkey draft';
    await field.fill(message);
    await page.evaluate(() => {
      Object.defineProperty(visualViewport, 'height', { value: 380, configurable: true });
      visualViewport.dispatchEvent(new Event('resize'));
    });
    await page.getByRole('button', { name: /Send with passkey, confirmed/ }).tap();
    const review = page.getByRole('button', { name: 'Review and sign', exact: true });
    await review.waitFor({ state: 'visible' });
    assert.equal(handoffs.length, 1);
    assert.equal(await field.inputValue(), message);
    await review.tap();
    await page.waitForURL(signerOrigin + '/**');
    assert.equal(handoffs.length, 2);
    assert.equal(handoffs[1].clientTurnId, handoffs[0].clientTurnId);
    assert.equal(handoffs[1].acknowledgedRevision, 'a'.repeat(32));
    assert.deepEqual(submissions, [draft, 'Queue once']);
    // An earlier queued attachment belongs to its own turn. The next text-only
    // follow-up keeps its signed action after keyboard dismissal and rotation.
    fileReceiptPhase = 'queued';
    await page.goto(origin + '/control/');
    await page.evaluate(() => localStorage.setItem('cos.sxDock', 'middle'));
    await page.goto('about:blank');
    await page.goto(origin + '/control/#/sessions/codex/fold-fixture');
    await page.locator('#session-queue').getByText('review.png', {exact: true}).waitFor();
    const followup = 'Please report the test results here.';
    const signedFollowup = page.getByRole('button', { name: /Queue with passkey, confirmed/ });
    await field.fill(followup);
    await page.evaluate(() => {
      Object.defineProperty(visualViewport, 'height', { configurable: true, get: () => document.activeElement?.id === 'session-input' ? 380 : innerHeight });
      visualViewport.dispatchEvent(new Event('resize'));
    });
    await signedFollowup.waitFor();
    // The OS dismisses its keyboard. Move focus out of the field and deliver the restored viewport.
    await field.blur();
    await page.evaluate(() => visualViewport.dispatchEvent(new Event('resize')));
    await page.waitForFunction(() => !document.documentElement.classList.contains('kb-up'));
    for (const [width, height] of [[449, 798], [787, 1119], [1119, 787]]) {
      await page.setViewportSize({ width, height });
      await signedFollowup.waitFor();
      assert.ok(await signedFollowup.evaluate(el => {
        const r = el.getBoundingClientRect();
        return r.width >= 44 && r.height >= 44 && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      }), 'Signed follow-up receives a tap after dismissal at width ' + width);
    }
    await signedFollowup.tap();
    await page.waitForURL(signerOrigin + '/**');
    assert.equal(handoffs.length, 3);
    assert.equal(handoffs[2].prompt, followup);
    assert.equal(handoffs[2].delivery, 'queue');
    assert.equal(handoffs[2].provider, 'codex');
    assert.equal(handoffs[2].sessionId, 'fold-fixture');
    assert.deepEqual(submissions, [draft, 'Queue once']);
    console.log(engine.name() + ' passed 48 viewport transitions and a signed follow-up from the compact composer.');
  } finally {
    await browser.close();
  }
}
