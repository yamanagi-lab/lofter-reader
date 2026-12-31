import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
const read = (file) => fs.readFileSync(new URL('../extension/' + file, import.meta.url), 'utf8');
function content() {
  const ctx = vm.createContext({
    location: { href: 'https://example.lofter.com/post/1_2' },
    console,
    URL,
    window: { scrollY: 0, innerHeight: 800 },
    document: { documentElement: { scrollHeight: 1600 }, visibilityState: 'visible' },
  });
  const files = JSON.parse(read('manifest.json')).content_scripts[0].js;
  for (const file of files)
    vm.runInContext(
      read(file).replace(
        '  boot();',
        `
    enabled = true; S = createState({postId:'2'});
    S.detail = {collectionId:'3'}; S.detailStatus = 'ok';
    storageSet = value => globalThis.saved = value;
    topVisiblePid = () => 'p_a';
    collectVisibleParagraphs = () => new Map([['p_a',[{tagName:'P', textContent:'正文',appendChild(){}}]]]);
    makeBubble = () => ({});
    Object.assign(globalThis,{s:S,savePositionNow,attachBubbles,buildContentIndex});
  `,
      ),
      ctx,
    );
  return ctx;
}
test('preview and pagehide preserve previous progress', () => {
  const c = content();
  c.s.resumeRecord = { postId: '1' };
  c.savePositionNow();
  assert.equal(c.saved, undefined);
  c.s.resumeRecord = null;
  c.s.readingStarted = true;
  c.savePositionNow();
  assert.equal(c.saved['lr.resume.v1.3'].postId, '2');
});
test('only uniquely verified paragraph text may receive a bubble', () => {
  const c = content();
  c.s.counts = { counts: { p_a: 3 } };
  for (const [value, n] of [
    [undefined, 0],
    [null, 0],
    ['修改', 0],
    ['正文', 1],
  ]) {
    c.s.contentIndex.set('p_a', value);
    c.attachBubbles(c.s);
    assert.equal(c.s.bubbles.size, n);
  }
});
test('duplicate ids in detail are ambiguous', () => {
  const c = content();
  c.DOMParser = class {
    parseFromString() {
      return { querySelectorAll: () => Array(3).fill({ id: 'p_a', textContent: '正文' }) };
    }
  };
  assert.notEqual(c.buildContentIndex('sample').get('p_a'), '正文');
});
for (const [label, pages, incomplete] of [
  ['empty page', [[1], []], true],
  ['repeated page', [[1], [1]], true],
  ['complete', [[1], [2]], false],
  ['overlap', [[1], [1, 2]], false],
]) {
  test('catalog ' + label, async () => {
    const ctx = vm.createContext({ chrome: { runtime: { onMessage: { addListener() {} } } } });
    vm.runInContext(read('background.js'), ctx);
    ctx.fetchCollectionPage = async () => {
      const ids = pages.shift() || [];
      return {
        blogInfo: {},
        items: ids.map((id) => ({ postId: String(id) })),
        collection: { id: 9, postCount: 2, blogId: 7 },
        rawCount: ids.length,
      };
    };
    const result = await ctx.fetchCollectionSimple('7', '9', '1');
    assert.equal(result.truncated, incomplete);
    assert.equal(result.items.length, incomplete ? 1 : 2);
  });
}
test('reply previews require matching post, author, paragraph and parent', async () => {
  const ctx = vm.createContext({ URLSearchParams, chrome: { runtime: { onMessage: { addListener() {} } } } });
  vm.runInContext(read('background.js'), ctx);
  const reply = { id: 4, replyL1CommentId: 3, blogId: 1, postId: 2, content: 'sample' };
  const parent = {
    id: 3,
    postId: 2,
    blogId: 1,
    pid: 'p_abc',
    l2Comments: [
      reply,
      { ...reply, id: 5, replyL1CommentId: 99 },
      { ...reply, postId: 6 },
      { ...reply, blogId: 7 },
    ],
  };
  ctx.requestJson = async () => ({
    code: 0,
    data: { list: [], hotList: [parent, { ...parent, pid: '' }, { ...parent, postId: 8 }] },
  });
  const result = await ctx.fetchPreviews('1', '2');
  assert.equal(result.length, 1);
  assert.equal(result[0].replies.length, 1);
  assert.equal(result[0].replies[0].id, '4');
});

const threads = vm.runInNewContext(read('content/replies.js') + ';LR_REPLIES', { AbortController });
test('DWR reads only callback rows and treats comment text as data', () => {
  const text = '";s1.id=0;<img> + 你好';
  const data =
    's1.id=9007199254740993;s1.postId=2;s1.content=' +
    JSON.stringify(text) +
    ';s1.publisherMainBlogInfo=s2;s2.blogNickName="private";s1.anonymousUser=true;' +
    "dwr.engine._remoteHandleCallback('1','0',[s1]);";
  const [item] = threads.parse(data, '2');
  assert.equal(item.content, text);
  assert.equal(item.id, '9007199254740993');
  assert.equal(item.author, '匿名用户');
  assert.throws(() => threads.parse(data, '3'));
  assert.throws(() => threads.parse('', '2'));
});

test('article pages shared across clicks, retry preserves rows and validates root and paragraph', async () => {
  const calls = [];
  const cache = threads.create({ postId: '2' }, async (_, offset) => {
    calls.push(offset);
    if (!offset)
      return [
        { id: '2', root: '1', content: 'A', author: 'Alice', time: 1 },
        ...Array.from({ length: 49 }, (_, i) => ({ id: String(i + 10) })),
      ];
    if (calls.length === 2) throw Error('offline');
    return [
      { id: '1', pid: 'p' },
      { id: '3', root: '1', target: '2', content: 'B', time: 2 },
      { id: '4', root: '5', target: '2', content: 'C' },
    ];
  });
  await Promise.all([cache.get('1', 'p', 2), cache.get('1', 'p', 2)]);
  assert.deepEqual(calls, [0]);
  await cache.get('1', 'p', 2);
  const list = await cache.get('1', 'p', 2);
  assert.equal(list.length, 2);
  assert.equal(list[1].to, 'Alice');
  assert.equal((await cache.get('1', 'wrong', 2)).length, 0);
  assert.deepEqual(calls, [0, 50, 50]);
  assert.equal(cache.exhausted, true);
});

test('reply binds the article, author and parent, escapes text, rejects invalid input', () => {
  const api = vm.runInNewContext(read('content/publish.js') + ';LR_PUBLISH');
  const post = { postId: '123', authorId: '456' },
    c = { id: '789', authorId: '101' };
  const data = api.body(post, c, '你好 & <>\n+');
  assert.ok(data.includes('c0-e3=string:' + encodeURIComponent('你好 &amp; &lt;&gt;<br>+')));
  assert.ok(data.includes('c0-e4=number:101\nc0-e5=number:789'));
  assert.ok(data.includes('replyToResponseId:reference:c0-e5'));
  for (const invalid of ['   ', 'x'.repeat(401)]) assert.throws(() => api.body(post, c, invalid));
  assert.throws(() => api.body(post, { ...c, id: '0' }, 'abc'));
});
test('only acknowledge a positive receipt bound to this post and parent', async () => {
  let calls = 0;
  const raw = "s0.id=8;s0.postId=2;s0.replyToResponseId=3;dwr.engine._remoteHandleCallback('1','0',s0);";
  const api = vm.runInNewContext(read('content/publish.js') + ';LR_PUBLISH', {
    location: { origin: 'https://example.lofter.com' },
    AbortSignal,
    fetch: async (url, opts) => {
      calls++;
      assert.equal(opts.credentials, 'same-origin');
      assert.equal(opts.redirect, 'manual');
      assert.equal(url, 'https://example.lofter.com/dwr/call/plaincall/PostBean.addPostResponse.dwr');
      return { ok: true, text: async () => raw };
    },
  });
  assert.equal((await api.send({ postId: '2', authorId: '1' }, { id: '3', authorId: '4' }, 'abc')).id, '8');
  assert.equal(calls, 1);
  assert.equal(api.receipt(raw, '2', '4'), null);
  assert.equal(api.receipt(raw, '1', '3'), null);
  assert.equal(api.receipt('login', '2', '3'), null);
  assert.ok(api.receipt(raw.replace('id=8', 'id=-100'), '2', '3').error);
});

test('readback requires a single new reply to the exact target above the old boundary', () => {
  const target = { id: '3', root: '1' };
  const row = { id: '4', root: '1', target: '3', content: 'A&amp;B<br>好' };
  const before = [row],
    fresh = { ...row, id: '5' };
  const match = (after) => threads.matchNew(before, after, target, 'A&B\n好');
  assert.equal(match([fresh, row]).id, '5');
  for (const after of [
    [row],
    [fresh],
    [row, fresh],
    [fresh, { ...fresh, id: '6' }, row],
    [{ ...fresh, target: '0' }, row],
    [{ ...fresh, root: '8' }, row],
  ])
    assert.equal(match(after), null);
  assert.equal(
    threads.matchNew(before, [{ ...fresh, target: '0' }, row], { id: '1', root: '1' }, 'A&B\n好').id,
    '5',
  );
});
test('nested receipts must bind both root and target', () => {
  const api = vm.runInNewContext(read('content/publish.js') + ';LR_PUBLISH');
  const raw =
    "s0.id=8;s0.postId=2;s0.replyToResponseId=3;s0.replyToL2ResponseId=5;dwr.engine._remoteHandleCallback('1','0',s0);";
  assert.equal(api.receipt(raw, '2', '5', '3').id, '8');
  assert.equal(api.receipt(raw, '2', '6', '3'), null);
  assert.equal(api.receipt(raw, '2', '5', '4'), null);
});

function offlineWorker(store = {}, status = 200, body = '{"code":0}') {
  const times = [];
  let now = 1700000000000;
  class Clock extends Date {
    static now() {
      return now;
    }
  }
  const ctx = vm.createContext({
    Date: Clock,
    URLSearchParams,
    AbortController,
    setTimeout(fn, delay) {
      if (delay < 15000) {
        now += delay;
        queueMicrotask(fn);
      }
    },
    clearTimeout() {},
    chrome: {
      runtime: { onMessage: { addListener() {} } },
      storage: {
        local: { get: async () => ({ ...store }), set: async (data) => Object.assign(store, data) },
      },
    },
    fetch: async (url, opts) => {
      times.push(now);
      assert.equal(opts.redirect, 'manual');
      return {
        ok: status === 200,
        status,
        type: status === 0 ? 'opaqueredirect' : 'basic',
        headers: { get: () => (status === 429 ? '7200' : null) },
        text: async () => body,
      };
    },
  });
  vm.runInContext(read('background.js'), ctx);
  return { ctx, times, advance: (ms) => (now += ms) };
}

test('deduplication, spacing, expiry and cross-worker time gate', async () => {
  const store = {};
  const { ctx, times, advance } = offlineWorker(store);
  await Promise.all([
    ctx.requestJson('/comment/a'),
    ctx.requestJson('/comment/a'),
    ctx.requestJson('/comment/b'),
  ]);
  assert.equal(times.length, 2);
  assert.equal(times[1] - times[0], 2000);
  await ctx.requestJson('/comment/a');
  assert.equal(times.length, 2);
  advance(31000);
  await ctx.requestJson('/comment/a');
  assert.equal(times.length, 3);
  const restarted = offlineWorker(store);
  restarted.advance(times[2] - times[0]);
  await restarted.ctx.reserve();
  assert.ok(store['lr.nextRequest'] >= times[2] + 4000);
});

for (const [status, body] of [
  [429, ''],
  [0, ''],
  [200, '{"code":429}'],
  [200, '{"meta":{"msg":"访问过于频繁"}}'],
]) {
  test('pause shared by all tabs on ' + status + ' ' + body, async () => {
    const store = {};
    const { ctx, times } = offlineWorker(store, status, body);
    await assert.rejects(ctx.requestJson('/article'), { code: 'RATE_LIMIT' });
    assert.equal(times.length, 1);
    const duration = store['lr.pauseUntil'] - times[0];
    assert.equal(duration, status === 429 ? 7200000 : 3600000);
    const other = offlineWorker(store);
    await assert.rejects(other.ctx.requestJson('/different'), { code: 'RATE_LIMIT' });
    await assert.rejects(other.ctx.reserve(), { code: 'RATE_LIMIT' });
    other.advance(duration + 1);
    assert.equal(other.times.length, 0);
    await other.ctx.requestJson('/different');
    assert.equal(other.times.length, 1);
  });
}

test('rate page signals pause without fetching or reloading', async () => {
  const { ctx, times } = offlineWorker();
  const window = {};
  window.top = window;
  let paused;
  vm.runInNewContext(read('content/rate-limit.js'), {
    window,
    location: { pathname: '/front/blog/post-redirect/rate-limiting' },
    chrome: {
      runtime: {
        sendMessage(msg) {
          assert.equal(msg.type, 'lr:limited');
          return (paused = ctx.pauseRequests());
        },
      },
    },
  });
  await paused;
  await assert.rejects(ctx.reserve(), { code: 'RATE_LIMIT' });
  assert.deepEqual(times, []);
});

test('blocked reply preflight never submits', async () => {
  let sent = 0;
  const api = vm.runInNewContext(read('content/replies.js') + ';LR_REPLIES', {
    AbortSignal,
    chrome: {
      runtime: { sendMessage: async () => ({ ok: false, error: { code: 'RATE_LIMIT', message: '暂停' } }) },
    },
  });
  assert.equal(
    (
      await api.verifiedSend('1', {}, 'test', async () => {
        sent++;
      })
    ).error,
    '暂停',
  );
  assert.equal(sent, 0);
});
