// Render the real Today route with isolated responses. Set QA_OUTPUT to save screenshots.
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const { webkit, chromium, expect } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright/test');
const root = process.env.QA_SOURCE || fileURLToPath(new URL('..', import.meta.url));
const assets = path.join(root, 'server/web-control') + path.sep;
const origin = 'http://127.0.0.1:18987';
const summary = 'One thing needs you, and three more can wait until tomorrow. Dr. Lee is waiting for your reply on the 2:15 AM schedule. Two sessions finished review. The phone build is ready for you to test.';
const mime = { '.css': 'text/css', '.js': 'text/javascript', '.html': 'text/html', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const fixtures = {
  '/api/web-session/status': {authenticated: true, serverName: 'Test Mac'},
  '/api/health': {status: 'ok', features: {durableQueryJobs: true}},
  '/api/models': {options: [], capabilities: {durableQueryJobs: {enabled: true}}},
  '/api/agent-sessions': {sessions: [
    {session_id:'aaaaaaaa-1111-4111-8111-111111111111',title:'Test session',provider:'codex',running:true,running_active:true}
  ]}, '/api/work-board/your-move': {items: []},
  '/api/web-bridge/memories': {details: {learningToReview: 0}},
  '/api/welcome-context': {}, '/api/meetings/live-chunks': {sessions: []},
  '/api/inbox/summary': {unread: 0, waiting: 0}
};
const output = process.env.QA_OUTPUT;
if (output) await mkdir(output, {recursive: true});
async function run(browser, name, width, height, touch) {
  const ctx = await browser.newContext({viewport: {width,height}, screen: {width,height}, hasTouch: touch, isMobile: touch, serviceWorkers: 'block', timezoneId: 'America/Chicago', locale: 'en-US'});
  try {
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    let brief = {text: summary, at: new Date(Date.now()-360000).toISOString(), state: 'stale'};
    const responses = {...fixtures};
    let briefReads = 0;
    let forcedReads = 0;
    const reason = !touch ? 'daily_cap' : width < 600 ? 'maintenance' : '';
    const expectedStatus = !touch ? 'Daily summary limit reached' : width < 600 ? 'No new summary while COS updates' : '';
    await ctx.route('**/*', async route => {
      const u = new URL(route.request().url());
      if (u.origin !== origin) return route.abort();
      if (u.pathname === '/api/events') return route.fulfill({status: 204});
      if (u.pathname === '/api/today/brief') {
        briefReads++;
        const req = route.request();
        if (req.method() === 'POST' && req.postDataJSON()?.force) {
          forcedReads++;
          return route.fulfill({json: reason ? {...brief, reason} : brief});
        }
        return route.fulfill({json: brief});
      }
      if (u.pathname.startsWith('/api/')) return route.fulfill({json: responses[u.pathname] || {}});
      if (!u.pathname.startsWith('/control/')) return route.fulfill({status: 404});
      const file = path.resolve(assets, u.pathname.slice(9) || 'index.html');
      if (!file.startsWith(assets)) return route.fulfill({status: 404});
      try { return await route.fulfill({body: await readFile(file), contentType: mime[path.extname(file)] || 'application/octet-stream'}); }
      catch { return route.fulfill({status: 404}); }
    });
    await page.goto(origin + '/control/#/today');
    const story = page.locator('#today-story');
    await expect(story.locator('li')).toHaveCount(3);
    await expect(story.locator('.story-when')).toContainText('Things have moved since');
    await expect(story.locator('li').first()).toHaveText('Dr. Lee is waiting for your reply on the 2:15 AM schedule.');
    assert.equal(await story.locator('p,li').allTextContents().then(rows=>rows.join(' ')), summary);
    const draft = page.locator('#today-ask-input');
    const composer = page.locator('#today-ask');
    async function checkAskLayout() {
      await expect(composer).toBeVisible();
      const field = await draft.boundingBox();
      const send = await composer.getByRole('button', {name:'Send'}).boundingBox();
      const shell = await composer.boundingBox();
      const running = await page.locator('.run-panel').first().boundingBox();
      assert(field && send && shell && running, JSON.stringify({field,send,shell,running}));
      assert(Math.abs(field.y + field.height/2 - send.y - send.height/2) < 3, name+' Today input and Send must share one row');
      assert(field.x + field.width <= send.x + 1 && send.x + send.width <= shell.x + shell.width, name+' Send fits beside field');
      assert(field.width >= shell.width - send.width - 22, name+' field fills the available row');
      assert(send.width >= 44 && send.height >= 44, name+' Send touch target');
      assert(running.y >= shell.y + shell.height + 8, name+' gap before Running');
    }
    await checkAskLayout();
    if (output) { await page.evaluate(()=>window.scrollTo(0,0)); await page.screenshot({path: path.join(output,name+'.png')}); }
    await draft.fill('Keep my question');
    for (const size of ['small','medium','large']) {
      await page.locator('html').evaluate((el,v)=>el.dataset.storySize=v,size);
      await expect(story.getByRole('list')).toBeVisible();
      assert(await story.evaluate(el=>[el,...el.querySelectorAll('p,li')].every(node=>node.scrollWidth<=node.clientWidth+1)), name+' '+size);
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1), name+' page width');
    }
    if (name === 'open-duo') {
      await page.setViewportSize({width:382,height:557});
      await expect(draft).toHaveValue('Keep my question');
      await checkAskLayout();
      await expect(story.locator('li')).toHaveCount(3);
      await page.setViewportSize({width,height});
    }
    await page.emulateMedia({colorScheme:'dark'});
    brief = {...brief, text: 'The review for '+ 'ExtendedTitle'.repeat(18)+' is ready. The estimate is 3.5 hours.', state:'fresh'};
    if (touch && width < 600) {
      // Exercise the narrow-touch refresh through the page gesture, with the draft still in place.
      const title = page.locator('#pane-today h1');
      const pull = () => title.evaluate(el => {
        for (let ancestor = el; ancestor; ancestor = ancestor.parentElement) ancestor.scrollTop = 0;
        const start = el.getBoundingClientRect();
        const finger = delta => ({identifier: 1, clientX: start.x + 10, clientY: start.y + 10 + delta, target: el});
        for (const [type, delta] of [['touchstart', 0], ['touchmove', 120], ['touchend', 120]]) {
          const event = new Event(type, {bubbles: true, cancelable: true});
          Object.defineProperty(event, 'touches', {value: type === 'touchend' ? [] : [finger(delta)]});
          Object.defineProperty(event, 'changedTouches', {value: [finger(delta)]});
          el.dispatchEvent(event);
        }
      });
      // A pull while editing is ignored. Dismissing the keyboard restores the gesture.
      await draft.focus();
      const readsWhileEditing = briefReads;
      await pull();
      await expect(story.locator('li')).toHaveCount(3);
      assert.equal(briefReads, readsWhileEditing);
      await draft.blur();
      await pull();
    } else {
      await page.locator('#today-refresh').click();
    }
    await expect(story.locator('li')).toHaveText(['The estimate is 3.5 hours.']);
    const visibleStatus = page.locator('#today-live-note');
    const spokenStatus = page.locator('#today-live-status');
    await expect(visibleStatus).toContainText('Updated just now');
    if (expectedStatus) await expect(visibleStatus).toContainText(expectedStatus);
    else await expect(visibleStatus).toHaveText(/Updated just now$/);
    await expect(spokenStatus).toHaveText(await visibleStatus.innerText());
    assert.equal(forcedReads, 1, name+' forced summary request');
    assert(await story.evaluate(el=>el.scrollWidth<=el.clientWidth+1), name+' long title');
    await expect(draft).toHaveValue('Keep my question');
    await story.evaluate(el => el.style.fontSize = '200%');
    assert(await story.evaluate(el=>el.scrollWidth<=el.clientWidth+1), name+' enlarged text');
    brief = {...brief, text:'Your calendar is clear.'};
    await page.reload();
    await expect(story.locator('p')).toHaveText(brief.text);
    await expect(story.locator('ul')).toHaveCount(0);
    // Fixed local quiet hours, two deferred items and a calendar title with literal markup.
    await page.clock.setFixedTime(new Date('2026-12-04T09:00:00Z'));
    brief = {text:'',state:'off'};
    responses['/api/voice/held-groups'] = {groups:[{}]};
    responses['/api/web-bridge/memories'] = {details:{learningToReview:1}};
    responses['/api/welcome-context'] = {nextEvent:{time:'2026-12-04T12:45:00Z',title:'Dr. Lee v2.4 <review>'}};
    responses['/api/agent-sessions'] = {sessions:[
      {session_id:'aaaaaaaa-1111-4111-8111-111111111111',provider:'codex',running:true,running_active:true},
      {session_id:'bbbbbbbb-2222-4222-8222-222222222222',provider:'codex',running:true,running_active:false}
    ]};
    await page.reload();
    await expect(story).toContainText('Two things can wait until tomorrow');
    await expect(story.locator('.story-lead')).toHaveText('Two things can wait until tomorrow.');
    await expect(story.getByRole('listitem')).toHaveText([
      'Dr. Lee v2.4 <review> is at 6:45 AM.',
      'One agent is working, with one more session open.'
    ]);
    await expect(story.locator('review,.story-when')).toHaveCount(0);
    await expect(page.locator('#today-ask')).toBeHidden();
    await expect(page.locator('#today-brief-action')).toBeHidden();
    if (output) await page.screenshot({path:path.join(output,name+'-counts.png')});
    assert(briefReads>=4);
    assert.deepEqual(errors,[]);
    console.log(name,width,height,'pass');
  } finally { await ctx.close(); }
}
for (const [engine, rows] of [[webkit,[['folded-duo',382,557],['folded-narrow',274,557],['open-duo',951,669],['open-short',951,539],['slab-iphone',390,844]]],[chromium,[['desktop',1440,900]]]]) {
  const browser = await engine.launch(engine === chromium ? {channel:'chrome'} : {});
  try { for (const [name,w,h] of rows) await run(browser,name,w,h,engine===webkit); }
  finally { await browser.close(); }
}
