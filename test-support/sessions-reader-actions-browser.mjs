// Exercise the actual session reader, list, and new-session form against isolated HTTP fixtures.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
const { webkit, chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright/test');
const origin = 'https://studio.fixture.ts.net';
const assets = new URL('../server/web-control/', import.meta.url);
const route = origin + '/control/#/sessions';
const types = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml' };
const sample = { id: 'session-fixture', provider: 'claude', display_label: 'Morning review', pinned: true, alive: true, modified: new Date().toISOString(), recent_turns:
  Array.from({ length: 50 }, (_, i) => ({ role: 'assistant', text: 'Transcript line ' + i + '. '.repeat(20) })) };
const question = { ...sample, id: 'waiting-fixture', display_label: 'Question fixture', agent_state: 'waiting',
  waiting_source: 'turn_end', waiting_kind: 'question', waiting_detail: 'Run the review now?', waiting_choices: ['Run review', 'Later'] };
const detailRoute = route + '/claude/' + sample.id;
const answers = {
  '/api/web-session/status': { authenticated: true, serverName: 'Fixture' },
  '/api/agent-sessions': { sessions: [sample, question] },
  ['/api/agent-sessions/claude/' + sample.id]: sample,
  ['/api/agent-sessions/claude/' + question.id]: question,
  '/api/agent-sessions/claude/new-fixture': { ...sample, id: 'new-fixture', display_label: 'New fixture session' },
  '/api/health': { status: 'ok', features: { durableQueryJobs: true, durableQueryJobsProtocol: 1, claude: true } },
  ['/api/agent-sessions/claude/' + sample.id + '/attachability']: { attachable: false, reason: 'unverifiable_liveness_socket', reasonCopy: 'COS could not confirm the owning app is still live, so it will not continue this thread. Fork it instead.' },
  '/api/models': { options: [] },
  '/api/message-counter': { era: 'fixture-era' },
};
for (const engine of [webkit, chromium]) {
  const browser = await engine.launch(engine === chromium ? { channel: 'chrome' } : {});
  try {
    for (const [width, height, touch, right] of [[1119, 787, true, 84], [951, 539, true, 34], [548, 797, true, 0], [798, 548, true, 0], [390, 844, true, 0], [1440, 900, false, 0]]) {
      const narrow = width < 760, duo = touch && width !== 390;
      const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, serviceWorkers: 'block',
        // A Duo keeps reporting its folded screen shape even with an open, much wider PWA viewport.
        screen: duo ? { width: 466, height: 678 } : { width, height } });
      const submits = [];
      await context.addInitScript(duo => {
        Object.defineProperty(navigator, 'standalone', { value: true });
        if (duo) Object.defineProperty(visualViewport, 'scale', { value: 0.85 });
      }, duo);
      await context.route('**/*', async r => {
        const u = new URL(r.request().url());
        if (u.origin !== origin) return r.abort();
        if (r.request().resourceType() === 'eventsource') return r.fulfill({ status: 204, contentType: 'text/event-stream' });
        if (u.pathname === '/api/query-jobs' && r.request().method() === 'POST') {
          const body = r.request().postDataJSON();
          submits.push(body);
          return r.fulfill({ status: 201, json: { job: { ...body, status: 'running', provider: 'claude',
            cliSessionId: 'new-fixture', providerOwnershipConfirmedAt: new Date().toISOString() } } });
        }
        if (u.pathname.startsWith('/api/')) return r.fulfill({ json: answers[u.pathname] || {} });
        if (!u.pathname.startsWith('/control/')) return r.fulfill({ status: 404 });
        const name = u.pathname.slice('/control/'.length) || 'index.html';
        try { return await r.fulfill({ body: await readFile(new URL(name, assets)), contentType: types[extname(name)] }); }
        catch (e) { if (e.code !== 'ENOENT') throw e; return r.fulfill({ status: 404 }); }
      });
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      const launchers = page.locator('[data-sx="start-session"]:visible, [data-rail-act="start"]:visible');
      await page.goto(route + '/t/sessions');
      await launchers.first().waitFor();
      assert.equal(await launchers.count(), 1, 'One New session action on the list opened by a notification');
      await page.goto(route);
      await launchers.first().waitFor();
      assert.equal(await launchers.count(), 1, 'One active New session action on the index');
      const splitTop = () => page.locator('#sessions-split').evaluate(el => el.getBoundingClientRect().top);
      const listY = await splitTop();
      const nav = page.locator('#navbar');
      const isSplit = width >= 760;
      const listNav = isSplit ? await nav.boundingBox() : null;
      if (isSplit) {
        assert.ok(listNav && listNav.height > 0, 'The bare list keeps the reader toolbar');
        assert.equal(await nav.locator('#crumbs').innerText(), 'Sessions');
        assert.ok(await nav.getByRole('button', { name: 'Start a session' }).isVisible());
      }
      if (duo && width < 600) {
        const section = page.locator('#section-btn');
        assert.equal(await section.innerText(), 'Sessions');
        assert.equal(await page.locator('#sessions-hero').isVisible(), false, 'No second Sessions title below the dropdown');
        const barBox = await page.locator('#topbar').boundingBox();
        assert.ok(listY - (barBox.y + barBox.height) < 16, 'Search follows the section bar');
        await section.click();
        await page.locator('#sessions-view-menu').getByRole('menuitem', {name: 'Usage',exact: true}).waitFor();
        await page.keyboard.press('Escape');
      }
      await page.locator('button[data-session="claude|' + sample.id + '"]').click();
      await page.locator('#session-input').waitFor();
      const options = page.locator('#session-verdict .sx-availability');
      await options.waitFor();
      const dock = await page.locator('#session-dock').boundingBox();
      const thread = await page.locator('#session-body').boundingBox();
      assert.ok(dock.height <= 182 && thread.height >= dock.height, JSON.stringify({ width, dock, thread }));
      const summary = options.locator('summary');
      await summary.focus(); await page.keyboard.press('Enter');
      const fork = options.getByRole('button', { name: 'Fork with this message' });
      assert.ok(await fork.isVisible());
      await fork.focus(); assert.ok(await fork.evaluate(el => el === document.activeElement));
      await summary.click();
      assert.equal(await fork.isVisible(), false);
      if (isSplit) {
        const navBox = await nav.boundingBox();
        assert.ok(Math.abs(navBox.height - listNav.height) < 1);
        assert.ok(Math.abs(await splitTop() - listY) < 1, 'Opening the reader keeps the split in place');
      }
      await page.evaluate(right => {
        document.documentElement.style.setProperty('--safe-right', right + 'px');
        document.documentElement.style.setProperty('--safe-bottom', '34px');
      }, right);
      assert.equal(await launchers.count(), 1, 'One active New session action while reading');
      if (duo) assert.ok(await page.locator('html.short-screen').count());
      const list = page.locator('#sessions-list-col');
      const hide = page.getByRole('button', { name: 'Hide list', exact: true });
      const show = page.getByRole('button', { name: 'Show list', exact: true });
      if (!narrow) {
        assert.ok(await list.isVisible());
        assert.ok(await list.getByRole('button', { name: 'Start a session' }).isVisible());
        await hide.click();
        assert.equal(await list.isVisible(), false);
        await show.click();
        assert.equal(await list.isVisible(), true);
        await hide.click();
        // Returning to the list while the full-width preference is set must not leave a dead, mislabeled reader.
        await page.goto(route);
        await list.waitFor();
        assert.equal(await show.isVisible(), false);
        await page.goto(detailRoute);
        await show.waitFor();
        assert.equal(await list.isVisible(), false);
        await show.click();
      }
      const field = page.locator('#session-input');
      await field.fill('Keep the current draft');
      if (width === 1119 || width === 548) {
        // The standalone device's panned software keyboard kept 380 CSS pixels visible starting at 407.
        await page.evaluate(() => {
          Object.defineProperties(visualViewport, {
            height: { value: 380, configurable: true }, offsetTop: { value: 407, configurable: true },
          });
          visualViewport.dispatchEvent(new Event('resize'));
        });
        await page.locator('html.kb-up').waitFor();
        const area = await field.boundingBox();
        const button = await page.locator('[data-sx="reader-fullscreen"]').boundingBox();
        assert.ok(area.y >= 407 && area.y + area.height <= 788, JSON.stringify(area));
        assert.ok(button.y >= 407 && button.y + button.height < area.y, JSON.stringify(button));
        await page.evaluate(() => {
          delete visualViewport.height;
          delete visualViewport.offsetTop;
          visualViewport.dispatchEvent(new Event('resize'));
        });
      }
      await field.blur();
      const expand = page.getByRole('button', { name: 'Full screen', exact: true });
      await expand.click();
      const exit = page.getByRole('button', { name: 'Exit full screen', exact: true });
      await exit.waitFor();
      assert.equal(await list.isVisible(), false);
      assert.equal(await page.locator('.rail').isVisible(), false);
      assert.equal(await launchers.count(), 1, 'One active New session action in full screen');
      const top = (await exit.boundingBox()).y;
      await page.locator('#session-body').evaluate(el => { el.scrollTop = 0; });
      await page.locator('#session-body').evaluate(el => { el.scrollTop = el.scrollHeight; });
      const box = await exit.boundingBox();
      assert.ok(Math.abs(box.y - top) < 1 && box.width >= 44 && box.height >= 44 && box.x + box.width <= width - right + 1, JSON.stringify(box));
      assert.ok(await exit.evaluate(el => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      }));
      assert.equal(await field.inputValue(), 'Keep the current draft');
      await page.keyboard.press('Escape');
      await expand.waitFor();
      assert.equal(await list.isVisible(), !narrow);
      if (!narrow) await hide.click();
      await page.getByRole('button', { name: 'New session', exact: true }).click();
      const dialog = page.locator('#session-start-dialog');
      await dialog.waitFor();
      await dialog.locator('#session-start-prompt').fill('Isolated launch canary');
      await dialog.locator('#session-start-submit').click();
      await dialog.waitFor({ state: 'hidden' });
      assert.equal(submits.length, 1);
      assert.equal(submits[0].query, 'Isolated launch canary');
      assert.equal(submits[0].messageEra, 'fixture-era');
      assert.equal(await field.inputValue(), 'Keep the current draft');
      await page.getByRole('link', { name: 'Open session' }).click();
      await page.getByRole('heading', { name: 'New fixture session' }).waitFor();
      const crumbs = page.locator(width < 600 ? '#nav-trail' : '#crumbs');
      assert.doesNotMatch(await crumbs.textContent(), /Morning review/, 'A peer session is never the parent');
      if (isSplit) {
        await page.goto(route);
        const first = page.locator('button[data-session="claude|' + sample.id + '"]');
        await first.click(); await page.getByRole('heading', { name: sample.display_label }).waitFor();
        await page.goto(route);
        await first.click(); await page.getByRole('heading', { name: sample.display_label }).waitFor();
        assert.deepEqual(await crumbs.locator('a').allTextContents(), ['Sessions']);
        await crumbs.locator('a').click(); await launchers.first().waitFor();
        assert.equal(page.url(), route);
      }
      // Start directly from the bare list too. The Open session receipt must only take one row in the frame.
      await page.goto(route);
      await page.reload();
      await launchers.first().click();
      await dialog.locator('#session-start-prompt').fill('Create from bare list');
      await dialog.locator('#session-start-submit').click();
      await dialog.waitFor({ state: 'hidden' });
      const receipt = page.locator('#session-start-receipt');
      const link = receipt.getByRole('link', { name: 'Open session' });
      await link.waitFor();
      const receiptRow = async () => {
        const box = await receipt.boundingBox(), linkBox = await link.boundingBox();
        const splitBox = await page.locator('#sessions-split').boundingBox();
        assert.ok(box.height <= 45 && linkBox.height >= 44 && box.y + box.height <= splitBox.y + 1,
          JSON.stringify({ box, linkBox, splitBox }));
      };
      await receiptRow();
      assert.equal(submits.length, 2);
      assert.equal(submits[1].query, 'Create from bare list');
      await link.click();
      await page.getByRole('heading', { name: 'New fixture session' }).waitFor();
      await receiptRow();
      if (width === 548 || width === 1119) {
        await field.fill('Reply after opening the receipt');
        await page.evaluate(() => {
          Object.defineProperties(visualViewport, {
            height: { value: 380, configurable: true }, offsetTop: { value: 407, configurable: true },
          });
          visualViewport.dispatchEvent(new Event('resize'));
        });
        await page.locator('html.kb-up').waitFor();
        await receiptRow();
        const body = await page.locator('#session-body').boundingBox(), composer = await field.boundingBox();
        assert.ok(body.y >= 407 && body.height >= 44 && body.y + body.height <= composer.y + 1 && composer.y + composer.height <= 788,
          JSON.stringify({ body, composer }));
      }
      await page.goto(route); await page.reload();
      await page.locator('button[data-session="claude|' + question.id + '"]').click();
      const card = page.locator('#session-mac-q');
      await card.getByText('Run the review now?', { exact: true }).waitFor();
      for (const choice of question.waiting_choices) {
        const button = card.getByRole('button', { name: choice });
        await button.click({ trial: true });
        assert.ok(await button.isEnabled());
        assert.ok(await button.evaluate(el => {
          const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        }), 'Question action tap target is reachable: ' + choice);
      }
      console.log(engine.name(), width, height, 'PASS', JSON.stringify({ idleDock: dock.height, idleTranscript: thread.height, questionChoices: question.waiting_choices.length }));
      await context.close();
    }
  } finally { await browser.close(); }
}
