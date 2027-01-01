import {writeFileSync} from 'node:fs';
class CDP {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.handlers = new Map();
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) reject(new Error(`${m.error.message} (${m.error.code})`));
        else resolve(m.result);
      } else if (m.method && this.handlers.has(m.method)) {
        for (const fn of this.handlers.get(m.method)) fn(m.params);
      }
    };
  }
  static async connect(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => {
      ws.onopen = res;
      ws.onerror = (e) => rej(new Error('ws connect failed'));
    });
    return new CDP(ws);
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(fn);
  }
  close() {
    try {
      this.ws.close();
    } catch {}
  }
}
import assert from 'node:assert/strict';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const list = async (route = 'list') =>
  (
    await fetch('http://127.0.0.1:' + process.env.CDP_PORT + '/json/' + route, {
      method: route === 'list' ? 'GET' : 'PUT',
    })
  ).json();
const evalIn = async (c, expression) =>
  (await c.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value;
const wait = async (fn, label) => {
  for (let i = 0; i < 90; i++) {
    if (await fn()) return;
    await sleep(100);
  }
  throw Error(label);
};
const create = async (path) => {
  const t = await list('new?about:blank');
  const c = await CDP.connect(t.webSocketDebuggerUrl);
  c.on('Fetch.requestPaused', (p) =>
    c.send('Fetch.fulfillRequest', {
      requestId: p.requestId,
      responseCode: 200,
      responseHeaders: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }],
      body: Buffer.from('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><body><h2>潮汐时间表</h2><article><p>　　退潮后的第一班渡轮在清晨六点靠岸。旧码头上只剩下一只生了锈的铜铃，风一吹，声音能传到山坡上的邮局。</p><p id="p_a">他把最后一封信留在了灯塔里。</p><p>　　那天我沿着台阶往上走，数到第八十一级时，海面上的雾终于散开了。窗台上搁着一张褪色的潮汐时间表，背面是我熟悉的字迹。</p><p>　　“等海水退到白线下面，就可以走过去了。”</p><p>　　我抬起头，远处的礁石之间，果然有一条窄窄的路。水光从一块石头跳到另一块石头，像是有人在前面提着灯。</p><p>　　钟声响起的时候，蓝色的门开了。</p></article></body></html>').toString(
        'base64',
      ),
    }),
  );
  await c.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  await c.send('Page.navigate', { url: 'https://www.demo.invalid/' + path });
  return c;
};
const host = "document.getElementById('lofter-reader-host')";
const open = async () => {
  const c = await create('post/1_2');
  await wait(() => evalIn(c, host + "?.dataset.lrDetail==='idle'"), 'boot');
  return c;
};
const click = (c, sel) => evalIn(c, host + ".shadowRoot.querySelector('" + sel + "').click()");
try {
  const a = await open();
  let worker;
  await wait(
    async () =>
      (worker = (await list()).find(
        (t) => t.type === 'service_worker' && t.url.includes('kolgojkdojoedeloocgmepnjcijdmngg'),
      )),
    'worker',
  );
  const w = await CDP.connect(worker.webSocketDebuggerUrl);
  await w.send('Runtime.enable');
  const count = () => evalIn(w, 'mockRequests.length');
  await click(a, '.lr-read');
  await sleep(400);
  assert.equal(await count(), 0);
  console.log('PASS idle and reading mode');
  await click(a, '.lr-cmt-btn');
  await wait(() => evalIn(a, "!!document.querySelector('.lr-pbubble')"), 'bubble');
  await evalIn(a, "document.querySelector('.lr-pbubble').click()");
  const rows = () => evalIn(a, host + ".shadowRoot.querySelectorAll('.lr-comment').length");
  await wait(async () => (await rows()) === 1, 'first page');
  await sleep(2150);
  assert.equal(await count(), 3);
  assert.equal(await rows(), 1);
  await click(a, '.lr-retry-link');
  await wait(async () => (await rows()) === 2, 'second page');
  assert.equal(await count(), 4);
  console.log('PASS manual pagination', await evalIn(w, 'mockRequests.map(t=>t-mockRequests[0])'));
  const b = await open();
  await click(b, '.lr-cmt-btn');
  await wait(() => evalIn(b, "!!document.querySelector('.lr-pbubble')"), 'cached');
  assert.equal(await count(), 4);
  console.log('PASS second tab cache');
  const rect = sel => evalIn(a,host+".shadowRoot.querySelector('"+sel+"').getBoundingClientRect().toJSON()");
  const shot=async name=>{
    const png=await a.send('Page.captureScreenshot',{format:'png'});
    writeFileSync(process.env.LR_OUT+'/'+name+'.png',Buffer.from(png.data,'base64'));
  };
  const resize=async(width,height=820)=>{
    await a.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
    await sleep(400);
  };
  const bubble=()=>evalIn(a,"document.querySelector('.lr-pbubble').click()");
  const motion=sel=>evalIn(a,host+".shadowRoot.querySelector('"+sel+"').getAnimations().map(m=>m.transitionProperty)");
  const checkDock=async()=>{
    const dock=await rect('.lr-toolbar'),panel=await rect('.lr-cmt');
    assert.ok(dock.left>=0 && dock.right<=(await evalIn(a,'innerWidth')));
    assert.ok(panel.bottom+6<=dock.top,JSON.stringify({dock,panel}));
    assert.equal(await evalIn(a,"getComputedStyle(document.querySelector('.lr-para-active')).boxShadow"),'none');
  };
  await resize(1480);
  await checkDock();
  const before=await rect('.lr-toolbar');
  await click(a,'.lr-cmt-close');
  assert.ok((await motion('.lr-cmt')).includes('transform'),'close motion');
  await sleep(360);
  assert.equal((await rect('.lr-toolbar')).right,before.right);
  assert.equal((await rect('.lr-cmt')).width,0);
  await bubble();
  assert.ok((await motion('.lr-cmt')).includes('transform'),'open motion');
  await wait(async()=>await rows()===1,'reopen');
  await click(a,'.lr-retry-link');
  await click(a,'.lr-toc-btn');
  await wait(()=>evalIn(a,host+".dataset.lrToc==='ok'"),'catalog');
  await sleep(400);
  await checkDock();
  await shot('desktop');
  assert.ok((await rect('.lr-cmt')).height < 650);
  await click(a,'.lr-toc-close');
  await sleep(55);
  await click(a,'.lr-toc-btn');
  await sleep(350);
  assert.ok((await rect('.lr-toc')).width>0);
  await click(a,'.lr-toc-close');
  await sleep(300);
  for(const width of [1200,1100,900,390,320]){
    await resize(width,width<500?780:820);
    await checkDock();
    if(width===390)await shot('narrow');
  }
  await resize(1280);
  await evalIn(a,"(()=>{const theme="+host+".shadowRoot.querySelector('select[name=theme]');theme.value='night';theme.dispatchEvent(new Event('input',{bubbles:true}));})()");
  await sleep(400);
  await shot('night');
  await click(a,'.lr-read');
  await sleep(300);
  const orig=await rect('.lr-toolbar');
  await bubble();
  await sleep(400);
  assert.equal((await rect('.lr-toolbar')).right,orig.right);
  await checkDock();
  await a.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  await click(a,'.lr-cmt-close');
  await sleep(50);
  assert.equal((await rect('.lr-cmt')).width,0);
  assert.equal(await count(),5);
  console.log('PASS UI geometry and reduced motion');
  await create('front/blog/post-redirect/rate-limiting');
  await wait(() => evalIn(w, 'pausedUntil>Date.now()'), 'pause');
  await evalIn(w, 'memo.clear()');
  const d = await open();
  await click(d, '.lr-toc-btn');
  await wait(() => evalIn(d, host + ".dataset.lrDetail==='error'"), 'blocked');
  assert.equal(await count(), 5);
  console.log('PASS global stop');
  process.exit(0);
} catch (err) {
  console.error(err);
  process.exit(1);
}
