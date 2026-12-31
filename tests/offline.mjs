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
      body: Buffer.from('<html><body><article><p id="p_a">Sample</p></article></body></html>').toString(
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
  await create('front/blog/post-redirect/rate-limiting');
  await wait(() => evalIn(w, 'pausedUntil>Date.now()'), 'pause');
  await evalIn(w, 'memo.clear()');
  const d = await open();
  await click(d, '.lr-toc-btn');
  await wait(() => evalIn(d, host + ".dataset.lrDetail==='error'"), 'blocked');
  assert.equal(await count(), 4);
  console.log('PASS global stop');
  process.exit(0);
} catch (err) {
  console.error(err);
  process.exit(1);
}
