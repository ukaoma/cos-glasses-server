// Isolated folded WebKit navigation. Every request is intercepted. The fixture supplies
// an in-memory key and a fake authenticator. signer-page.test.ts checks proof verification.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { webkit, expect } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright/test');
const root = process.env.QA_SOURCE || fileURLToPath(new URL('..', import.meta.url));
const base = 'https://fixture.tail00000a.ts.net', control = base + ':3143', signer = base + ':3144';
const id = 'a4b2b4dd-e40c-4b08-8a11-c89a018c197d', handoffId = 'h'.repeat(24), returnTag = 'a'.repeat(24);
const session = '#/sessions/claude/' + id, baseline = process.argv.includes('--baseline');
const busyQueue = process.argv.includes('--busy-queue');
const row = { session_id: id, provider: 'claude', display_label: 'Original chat', agent_state: 'idle', last_turn_ended: true };
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const fakeStore = `Object.defineProperty(navigator, 'credentials', {value: {get: async () => {
  const fake = Uint8Array.of(1,2,3).buffer;
  return {rawId:fake,response:{authenticatorData:fake,clientDataJSON:fake,signature:fake}};
}}});
window.COSSignerStore = {get: async () => ({
  keyPair: await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']),
  state:'enrolled',kid:'f'.repeat(22),credentialId:'ZmFrZQ'
})};`;
const queueSizes = [['slab',390,844], ['folded',382,557], ['open',951,539]];
const browser = await webkit.launch();
try {
  for (const [outcome, localTrip, width = 382, height = 557] of (busyQueue ? queueSizes.map(([form,w,h]) => ['queued',form,w,h]) : baseline ? [['completed', 'absent']] : [
    ['completed','absent'], ['queued','other'], ['completed','same'], ['pending','absent'], ['refused','absent'], ['offline','absent'],
  ])) {
    const ctx = await browser.newContext({ viewport: { width,height }, isMobile:true, hasTouch:true, serviceWorkers:'block' });
    try {
      const page = await ctx.newPage();
      let posts = 0, openedSession = false, queuedDraft;
      const errors = []; page.on('pageerror', err => errors.push(err.message));
      await page.addInitScript(({ control, signer, localTrip, id, returnTag }) => {
        if (location.origin === control && localTrip !== 'absent') {
          sessionStorage.setItem('cos.phoneTrip', JSON.stringify({v:1, at:Date.now(), provider:'claude', id,
            key:'fixture-turn-key', bindingId:'b-1', text:'fixture words', returnTag: localTrip === 'same' ? returnTag : 'b'.repeat(24),
            from:'thread',item:'fi_42',top:60}));
        }
      }, { control, signer, localTrip: busyQueue ? 'absent' : localTrip, id, returnTag });
      await ctx.route('**/*',async route => {
        const req = route.request(), u = new URL(req.url());
        if (![control,signer].includes(u.origin)) return route.abort();
        if (u.pathname.startsWith('/api/')) {
          let body = {};
          if (u.origin === signer) {
            if (u.pathname.endsWith('/handoff/claim')) {
              const turn = busyQueue
                ? {delivery:'queue', bindingId:null, cosSessionId:queuedDraft.cosSessionId, clientTurnId:queuedDraft.clientTurnId}
                : {bindingId:'b-1',clientTurnId:'fixture-turn-key',epoch:1,targetKey:'fixture'};
              body = {ok:true,handoff:{provider:'claude',sessionId:id,bindingId:turn.bindingId,words:busyQueue ? queuedDraft.prompt : 'fixture words',
                handoffId,returnTag,scope:{kind:'message'},attachments:[],turn}};
            } else if (busyQueue && u.pathname.endsWith('/passkey-queued-turns') && req.method()==='POST') {
              posts++;
              assert.deepEqual(req.postDataJSON(),{prompt:queuedDraft.prompt,clientTurnId:queuedDraft.clientTurnId,cosSessionId:queuedDraft.cosSessionId});
              return route.fulfill({status:202,json:{queued:true,clientTurnId:queuedDraft.clientTurnId}});
            }
            else if (u.pathname.endsWith('/nonce')) return route.fulfill({status:201,json:{ok:true,nonce:'n'.repeat(32),epoch:1,aud:'a'.repeat(64)}});
            else if (u.pathname.endsWith('/b-1/turns') && req.method()==='POST') {
              posts++;
              if (outcome==='offline') return route.abort('failed');
              return route.fulfill({status:outcome==='refused'?409:202,json:{outcome,reasonCopy:'Refused by session.'}});
            } else return route.abort();
          } else if (u.pathname==='/api/web-session/status') body={authenticated:true};
          else if (u.pathname==='/api/health') body={status:'ok',features:{},capabilities:{},webKeySigner:1};
          else if (u.pathname==='/api/web-key/status') body={ok:true,activeKeys:1};
          else if (u.pathname==='/api/web-key/packets') body={ok:true,packets:[]};
          else if (busyQueue && u.pathname.endsWith('/attachability')) body={attachable:false,reason:'native_thread_working',midTurn:{available:true}};
          else if (busyQueue && u.pathname.endsWith('/queued-turns')) body={turns:posts?[{...queuedDraft,prompt:queuedDraft.prompt,status:'waiting',requirePasskey:true}]:[]};
          else if (busyQueue && u.pathname==='/api/web-key/handoff') {
            queuedDraft=req.postDataJSON(); assert.equal(queuedDraft.delivery,'queue'); assert.equal(queuedDraft.sessionId,id);
            return route.fulfill({status:201,json:{ok:true,handoffId,returnTag,signerUrl:signer+'/#h='+handoffId}});
          }
          else if (u.pathname==='/api/agent-sessions') body={sessions:[row],total:1};
          else if (u.pathname==='/api/agent-sessions/claude/'+id) {
            openedSession=true;
            body={...row, recent_turns:[{role:'assistant',text:'Original session transcript',at:new Date().toISOString()}]};
          } else if (u.pathname==='/api/events' || u.pathname.endsWith('/stream')) return route.fulfill({status:204});
          return route.fulfill({json:body});
        }
        let file;
        if (u.origin===signer && u.pathname==='/signer-store.js') return route.fulfill({contentType:'text/javascript',body:fakeStore});
        if (u.origin===signer) file=path.join(root,'server/web-signer',u.pathname==='/'?'index.html':u.pathname.slice(1));
        else if (u.pathname.startsWith('/control/')) file=path.join(root,'server/web-control',u.pathname.slice(9)||'index.html');
        else return route.abort();
        try { return await route.fulfill({contentType:mime[path.extname(file)]||'application/octet-stream',body:await readFile(file)}); }
        catch { return route.fulfill({status:404}); }
      });
      if (busyQueue) {
        await page.goto(control+'/control/'+session);
        const input=page.locator('#session-input'), go=page.locator('#session-form [data-phone-offer]');
        await expect(go).toHaveAttribute('aria-label', /Queue with passkey/);
        if (!(await go.isVisible())) await page.getByRole('button', {name:'Show all actions'}).tap();
        await expect(go).toHaveAccessibleName(/Queue with passkey/);
        await input.fill('Please summarize the next step.');
        await go.tap();
        await expect(page.locator('#sign-words')).toHaveText('Please summarize the next step.');
        await expect(page.locator('#sign-approve')).toHaveText('Queue with phone passkey');
      } else await page.goto(signer+'/#h='+handoffId);
      await page.locator('#sign-approve').tap();
      if (baseline || !['queued','completed'].includes(outcome)) {
        await expect(page.locator(baseline?'#done':'#problem')).toBeVisible();
        assert.equal(new URL(page.url()).origin,signer);
        await page.locator(baseline?'#done-back':'#back').tap();
      }
      const expected = baseline ? '#/today' : localTrip==='same' ? '#/messages/cos' : session;
      await expect(page).toHaveURL(control+'/control/'+expected);
      if (expected===session) {
        await expect(page.locator('#session-turns')).toContainText('Original session transcript');
        assert.ok(openedSession);
      }
      if (busyQueue) {
        await expect(page.locator('#session-input')).toHaveValue('');
        assert.deepEqual(errors,[]);
      }
      assert.equal(posts,1);
      assert.equal(ctx.pages().length,1);
      console.log('PASS',outcome,localTrip,expected);
    } finally { await ctx.close(); }
  }
} finally { await browser.close(); }
