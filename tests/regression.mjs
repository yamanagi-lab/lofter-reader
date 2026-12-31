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
  const list = await cache.get('1', 'p', 2);
  assert.equal(list.length, 2);
  assert.equal(list[1].to, 'Alice');
  assert.equal((await cache.get('1', 'wrong', 2)).length, 0);
  assert.deepEqual(calls, [0, 50, 50]);
  assert.equal(cache.exhausted, true);
});
