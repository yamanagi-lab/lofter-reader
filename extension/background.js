'use strict';

/**
 * LOFTER 阅读增强 · 后台 service worker
 *
 * 职责边界（与方案书「数据与权限」一致）：
 *  1. 网络请求限于预设的 6 种只读查询类型（文章详情 / 合集目录 / 作者合集列表 / 段评计数 / 段评列表 / 回复预览）；
 *  2. 所有参数都按白名单校验（纯数字 ID、p_ 开头的段落 ID、范围内的 offset）；
 *  另在同标签页内转发已确认的回复给原站评论框，后台不发送登录请求。
 *  3. 请求目标写死为 https://api.lofter.com，不接收调用方传入的 URL；
 *  4. 显式 credentials: 'omit'，不读取、不携带任何登录凭证，不申请 Cookie 权限；
 *  5. 不落盘缓存：只读响应短暂保留在后台内存，限流保护时间保存在本地。
 */

const API_ORIGIN = 'https://api.lofter.com';

const ENDPOINTS = {
  detail: `${API_ORIGIN}/oldapi/post/detail.api?product=lofter-android-8.3.20`,
  collection: `${API_ORIGIN}/v1.1/postCollection.api?product=lofter-android-8.3.20`,
  pCommentCounts: `${API_ORIGIN}/comment/pCommentCounts.json`,
  articleComments: API_ORIGIN + '/comment/l1/page.json',
  pCommentList: `${API_ORIGIN}/comment/pCommentList.json`,
};

const REQUEST_TIMEOUT_MS = 15000;
const COLLECTION_PAGE_LIMIT = 500;
const COLLECTION_MAX_PAGES = 3;
const COLLECTION_MAX_ITEMS = 5000;
const COMMENT_LIST_MAX_OFFSET = 5000;

const ID_RE = /^[1-9]\d{0,19}$/;
const PID_RE = /^p_[A-Za-z0-9_]{1,64}$/;

class LrError extends Error {
  constructor(code, message, status = 0) {
    super(message);
    this.name = 'LrError';
    this.code = code;
    this.status = status;
  }
}

function toId(value, label) {
  const s = typeof value === 'number' ? String(value) : value;
  if (typeof s !== 'string' || !ID_RE.test(s)) {
    throw new LrError('BAD_PARAM', `参数不合法：${label}`);
  }
  return s;
}

function toPid(value) {
  if (typeof value !== 'string' || !PID_RE.test(value)) {
    throw new LrError('BAD_PARAM', '参数不合法：段落 ID');
  }
  return value;
}

function toOffset(value) {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(n) || n < 0 || n > COMMENT_LIST_MAX_OFFSET) {
    throw new LrError('BAD_PARAM', '参数不合法：offset');
  }
  return n;
}

// One gate per extension, including anonymous lookups, the comment frame and diagnostics.
// Persist only timestamps. A restarted worker must not forget a server cooldown.
const PAUSE_KEY = 'lr.pauseUntil';
const NEXT_KEY = 'lr.nextRequest';
const interval = 2000;
const cooldown = 60 * 60 * 1000;
let pausedUntil = 0,
  nextAt = 0,
  waiting = 0,
  queue = Promise.resolve();
const memo = new Map();
const pending = new Map();

async function pauseRequests(retryAfter) {
  const delay = Number(retryAfter);
  const retry = Number.isFinite(delay) ? Date.now() + 1000 * delay : Date.parse(retryAfter);
  pausedUntil = Math.max(pausedUntil, Date.now() + cooldown, Number.isFinite(retry) ? retry : 0);
  const prior = await chrome.storage.local.get(PAUSE_KEY);
  pausedUntil = Math.max(pausedUntil, Number(prior[PAUSE_KEY]) || 0);
  await chrome.storage.local.set({ [PAUSE_KEY]: pausedUntil });
  return pausedUntil;
}
function assertActive() {
  if (pausedUntil > Date.now())
    throw new LrError(
      'RATE_LIMIT',
      '检测到访问限制，插件已暂停联网至 ' + new Date(pausedUntil).toLocaleString() + '，届时不会自动重试。',
      429,
    );
}
async function checkPause() {
  const state = await chrome.storage.local.get([PAUSE_KEY, NEXT_KEY]);
  pausedUntil = Math.max(pausedUntil, Number(state[PAUSE_KEY]) || 0);
  nextAt = Math.max(nextAt, Number(state[NEXT_KEY]) || 0);
  assertActive();
}
async function reserve() {
  if (waiting >= 3) throw new LrError('BUSY', '请求较多，请稍后手动重试。');
  waiting++;
  const slot = queue.then(async () => {
    await checkPause();
    if (nextAt > Date.now()) await new Promise((resolve) => setTimeout(resolve, nextAt - Date.now()));
    assertActive();
    nextAt = Date.now() + interval;
    await chrome.storage.local.set({ [NEXT_KEY]: nextAt });
    assertActive();
  });
  queue = slot.catch(() => {});
  try {
    await slot;
  } finally {
    waiting--;
  }
}
async function requestJson(url, options = {}) {
  const key = JSON.stringify([url, options.body || '']);
  const hit = memo.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  if (hit) memo.delete(key);
  if (pending.has(key)) return pending.get(key);
  const job = (async () => {
    await reserve();
    const value = await networkJson(url, options);
    if (
      value &&
      (value.code == null || Number(value.code) === 0) &&
      (!value.meta || Number(value.meta.status) === 200)
    ) {
      if (memo.size >= 32) memo.delete(memo.keys().next().value);
      const ttl = url.includes('/comment/') ? 30000 : 300000;
      memo.set(key, { expires: Date.now() + ttl, value });
    }
    return value;
  })();
  pending.set(key, job);
  try {
    return await job;
  } finally {
    pending.delete(key);
  }
}

async function networkJson(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let res;
  try {
    res = await fetch(url, {
      method: options.method || 'GET',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'manual',
      headers: options.headers,
      body: options.body,
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    if (err && err.name === 'AbortError') {
      throw new LrError('TIMEOUT', '请求超时，请稍后重试');
    }
    throw new LrError('NETWORK', '网络请求失败，请检查网络后重试');
  }
  if (res.status === 429 || res.type === 'opaqueredirect') {
    clearTimeout(timer);
    await pauseRequests(res.headers.get('Retry-After'));
    assertActive();
  }
  let text;
  try {
    text = await res.text();
  } catch (err) {
    clearTimeout(timer);
    throw new LrError('NETWORK', '读取响应失败，请稍后重试');
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    throw new LrError('HTTP_ERROR', `接口返回异常状态（HTTP ${res.status}）`, res.status);
  }
  try {
    const parsed = JSON.parse(text);
    if (
      Number(parsed?.code) === 429 ||
      Number(parsed?.meta?.status) === 429 ||
      /访问过于频繁|操作过于频繁|请求过于频繁/.test(parsed?.meta?.msg || parsed?.msg || '')
    ) {
      await pauseRequests();
      assertActive();
    }
    return parsed;
  } catch (err) {
    if (err instanceof LrError) throw err;
    throw new LrError('BAD_RESPONSE', '接口返回了无法解析的内容');
  }
}

async function postForm(url, fields) {
  const body = new URLSearchParams(fields).toString();
  return requestJson(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8' },
    body,
  });
}

function str(v) {
  return v === null || v === undefined ? '' : String(v);
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/* ------------------------------------------------------------------ */
/* 文章详情                                                            */
/* ------------------------------------------------------------------ */

async function fetchDetail(authorId, postId) {
  const json = await postForm(ENDPOINTS.detail, {
    targetblogid: authorId,
    postid: postId,
    needgetpoststat: '1',
    supportposttypes: '1,2,3,4,5,6',
    requestType: '0',
  });

  if (json && json.meta && Number(json.meta.status) !== 200) {
    throw new LrError('API_ERROR', `文章详情接口返回异常（${str(json.meta.msg) || json.meta.status}）`);
  }
  const posts = json && json.response && Array.isArray(json.response.posts) ? json.response.posts : [];
  const first = posts[0];
  const post = first && (first.post || first);
  if (!post || !post.id) {
    throw new LrError('NOT_FOUND', '文章不存在、已删除或暂不可见');
  }
  if (String(post.id) !== postId || String(post.blogId) !== authorId) {
    throw new LrError('IDENTITY_MISMATCH', '接口返回的文章与当前地址不一致，已停止读取');
  }

  const pc = post.postCollection && typeof post.postCollection === 'object' ? post.postCollection : null;
  const collectionId = post.collectionId ? str(post.collectionId) : pc && pc.id ? str(pc.id) : null;
  const validCollectionId = collectionId && ID_RE.test(collectionId) ? collectionId : null;
  const blogInfo = post.blogInfo && typeof post.blogInfo === 'object' ? post.blogInfo : {};

  return {
    id: String(post.id),
    blogId: String(post.blogId),
    title: str(post.title),
    permalink: str(post.permalink),
    type: num(post.type),
    content: typeof post.content === 'string' ? post.content : '',
    collectionId: validCollectionId,
    postCollection:
      pc && validCollectionId
        ? {
            id: validCollectionId,
            name: str(pc.name),
            description: str(pc.description),
            postCount: num(pc.postCount),
          }
        : null,
    blogInfo: {
      blogName: str(blogInfo.blogName),
      blogNickName: str(blogInfo.blogNickName),
    },
  };
}

/* ------------------------------------------------------------------ */
/* 合集目录                                                            */
/* ------------------------------------------------------------------ */

function normalizeCollectionItem(raw) {
  const entry = raw && typeof raw === 'object' ? raw : {};
  const post = entry.post || entry.postView || entry;
  if (!post || !post.id) return null;
  const blogInfo = post.blogInfo && typeof post.blogInfo === 'object' ? post.blogInfo : {};
  const postId = str(post.id);
  const blogId = str(post.blogId);
  if (!ID_RE.test(postId) || !ID_RE.test(blogId)) return null;

  let pageUrl = str(post.blogPageUrl);
  if (!isSafeLofterPostUrl(pageUrl)) pageUrl = '';

  return {
    postId,
    blogId,
    title: str(post.title),
    permalink: str(post.permalink),
    type: num(post.type),
    publishTime: num(post.publishTime),
    blogName: str(blogInfo.blogName),
    pageUrl,
  };
}

function isSafeLofterPostUrl(url) {
  if (typeof url !== 'string' || !url) return false;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && /(^|\.)lofter\.com$/i.test(u.hostname) && /^\/post\//.test(u.pathname);
  } catch (err) {
    return false;
  }
}

async function fetchCollectionPage(authorId, collectionId, offset) {
  const json = await postForm(ENDPOINTS.collection, {
    targetblogid: authorId,
    blogid: authorId,
    collectionid: collectionId,
    method: 'getCollectionSimple',
    offset: String(offset),
    limit: String(COLLECTION_PAGE_LIMIT),
    order: '1',
  });
  if (json && json.meta && Number(json.meta.status) !== 200) {
    throw new LrError('API_ERROR', `合集目录接口返回异常（${str(json.meta.msg) || json.meta.status}）`);
  }
  const response = json && json.response && typeof json.response === 'object' ? json.response : null;
  if (!response) {
    if (err instanceof LrError) throw err;
    throw new LrError('BAD_RESPONSE', '合集目录接口返回内容为空');
  }
  const collection =
    response.collection && typeof response.collection === 'object' ? response.collection : null;
  if (!collection || String(collection.id) !== collectionId) {
    throw new LrError('COLLECTION_MISMATCH', '合集信息与文章标注的合集不一致');
  }
  const blogInfo = response.blogInfo && typeof response.blogInfo === 'object' ? response.blogInfo : {};
  const rawItems = Array.isArray(response.items) ? response.items : [];
  const items = [];
  for (const raw of rawItems) {
    const normalized = normalizeCollectionItem(raw);
    if (normalized) items.push(normalized);
  }
  return { collection, blogInfo, items, rawCount: rawItems.length };
}

async function fetchCollectionSimple(authorId, collectionId, expectedPostId) {
  const first = await fetchCollectionPage(authorId, collectionId, 0);
  const collection = first.collection;
  const declaredCount = Math.max(num(collection.postCount), num(collection.chapterCount));
  const deduped = [];
  const seen = new Set();
  let page = first;
  let offset = 0;
  let complete = false;
  for (let n = 1; n <= COLLECTION_MAX_PAGES; n++) {
    const before = deduped.length;
    for (const item of page.items) {
      if (seen.has(item.postId)) continue;
      if (deduped.length >= COLLECTION_MAX_ITEMS) break;
      seen.add(item.postId);
      deduped.push(item);
    }
    offset += page.rawCount;
    if (declaredCount > 0 && deduped.length === declaredCount) {
      complete = true;
      break;
    }
    // 总数缺失时保留已取到的章节，但不把页长当成总数。
    if (!declaredCount && page.rawCount < COLLECTION_PAGE_LIMIT) break;
    if (deduped.length === before || deduped.length >= COLLECTION_MAX_ITEMS || n === COLLECTION_MAX_PAGES)
      break;
    page = await fetchCollectionPage(authorId, collectionId, offset);
  }

  if (deduped.length === 0) {
    throw new LrError('CATALOG_EMPTY', '合集目录为空，暂无法显示章节');
  }
  const currentIndex = expectedPostId ? deduped.findIndex((it) => it.postId === expectedPostId) : -1;
  if (expectedPostId && currentIndex === -1) {
    throw new LrError(
      'CATALOG_INCOMPLETE',
      `接口返回的目录共 ${deduped.length} 项，但未包含当前文章，暂不显示目录以免跳错章`,
    );
  }

  return {
    collection: {
      id: String(collection.id),
      name: str(collection.name),
      description: str(collection.description),
      postCount: declaredCount || deduped.length,
    },
    author: {
      blogId: str(collection.blogId || first.blogInfo.blogId || authorId),
      blogName: str(first.blogInfo.blogName),
      blogNickName: str(first.blogInfo.blogNickName),
    },
    items: deduped,
    currentIndex,
    truncated: !complete,
  };
}

async function fetchCollectionList(authorId) {
  const json = await postForm(ENDPOINTS.collection, {
    targetblogid: authorId,
    method: 'getCollectionList',
    needViewCount: '1',
    blogid: authorId,
  });
  if (json && json.meta && Number(json.meta.status) !== 200) {
    throw new LrError('API_ERROR', `作者合集接口返回异常（${str(json.meta.msg) || json.meta.status}）`);
  }
  const response = json && json.response && typeof json.response === 'object' ? json.response : {};
  const raw = Array.isArray(response.collections) ? response.collections : [];
  const collections = [];
  for (const entry of raw) {
    const col = entry && entry.collection ? entry.collection : entry;
    if (!col || !col.id) continue;
    const id = str(col.id);
    if (!ID_RE.test(id)) continue;
    collections.push({
      id,
      name: str(col.name),
      description: str(col.description),
      postCount: num(col.postCount) || num(col.chapterCount),
    });
  }
  return { collections };
}

/* ------------------------------------------------------------------ */
/* 段评                                                                */
/* ------------------------------------------------------------------ */

async function fetchCommentCounts(authorId, postId) {
  const url = `${ENDPOINTS.pCommentCounts}?postId=${encodeURIComponent(postId)}&blogId=${encodeURIComponent(authorId)}`;
  const json = await requestJson(url, { headers: { Accept: 'application/json, text/plain, */*' } });
  if (!json || Number(json.code) !== 0) {
    throw new LrError('API_ERROR', `段评计数接口返回异常${json && json.msg ? `（${str(json.msg)}）` : ''}`);
  }
  const list = json.data && Array.isArray(json.data.list) ? json.data.list : [];
  const counts = {};
  let total = 0;
  for (const entry of list) {
    if (!entry || typeof entry.pid !== 'string' || !PID_RE.test(entry.pid)) continue;
    const count = num(entry.count);
    if (count <= 0) continue;
    const prev = counts[entry.pid] || 0;
    const next = Math.max(prev, count);
    counts[entry.pid] = next;
    total += next - prev;
  }
  return { counts, total, paragraphs: Object.keys(counts).length, listed: list.length };
}

function normalizeReply(raw) {
  const item = raw && typeof raw === 'object' ? raw : {};
  const publisher =
    item.publisherBlogInfo && typeof item.publisherBlogInfo === 'object' ? item.publisherBlogInfo : {};
  return {
    id: str(item.id),
    author: str(publisher.blogNickName) || 'LOFTER 用户',
    authorId: str(publisher.blogId),
    content: str(item.content),
    publishTime: num(item.publishTime),
    likeCount: num(item.likeCount),
    replyTo: str(item.replyToBlogNickName || item.replyToName),
  };
}

function verifiedReplies(parent, authorId, postId) {
  if (!Array.isArray(parent.l2Comments)) return [];
  return parent.l2Comments
    .filter(
      (r) =>
        r &&
        ID_RE.test(str(r.id)) &&
        str(r.postId) === postId &&
        str(r.blogId) === authorId &&
        str(r.replyL1CommentId) === str(parent.id) &&
        typeof r.content === 'string' &&
        r.content,
    )
    .map(normalizeReply);
}

// The first article page may include reply previews missing from the paragraph list.
async function fetchPreviews(authorId, postId) {
  const query = new URLSearchParams({
    postId,
    blogId: authorId,
    offset: 0,
    needGift: 1,
    openFansVipPlan: 0,
    dunType: 1,
  });
  const json = await requestJson(ENDPOINTS.articleComments + '?' + query);
  if (json?.code !== 0 || !json.data || !Array.isArray(json.data.list))
    throw new LrError('API_ERROR', '回复预览暂时不可用');
  const rows = [...json.data.list, ...(Array.isArray(json.data.hotList) ? json.data.hotList : [])];
  return rows
    .filter(
      (r) =>
        r &&
        str(r.postId) === postId &&
        str(r.blogId) === authorId &&
        ID_RE.test(str(r.id)) &&
        PID_RE.test(str(r.pid)),
    )
    .map((r) => ({ id: str(r.id), pid: r.pid, replies: verifiedReplies(r, authorId, postId) }))
    .filter((r) => r.replies.length);
}

async function fetchCommentList(authorId, postId, pid, offset) {
  const url =
    `${ENDPOINTS.pCommentList}?postId=${encodeURIComponent(postId)}&blogId=${encodeURIComponent(authorId)}` +
    `&offset=${offset}&pid=${encodeURIComponent(pid)}`;
  const json = await requestJson(url, { headers: { Accept: 'application/json, text/plain, */*' } });
  if (!json || Number(json.code) !== 0) {
    throw new LrError('API_ERROR', `段评详情接口返回异常${json && json.msg ? `（${str(json.msg)}）` : ''}`);
  }
  const list = json.data && Array.isArray(json.data.list) ? json.data.list : [];
  const items = [];
  for (const raw of list) {
    if (!raw || raw.id === undefined || raw.id === null) continue;
    const publisher =
      raw.publisherBlogInfo && typeof raw.publisherBlogInfo === 'object' ? raw.publisherBlogInfo : {};
    if (str(raw.blogId) !== authorId || str(raw.postId) !== postId || raw.pid !== pid) continue;
    const replies = verifiedReplies(raw, authorId, postId);
    items.push({
      id: str(raw.id),
      author: str(publisher.blogNickName) || 'LOFTER 用户',
      authorId: str(publisher.blogId),
      isAuthor: str(publisher.blogId) === authorId,
      content: str(raw.content),
      publishTime: num(raw.publishTime),
      likeCount: num(raw.likeCount),
      replyCount: num(raw.l2Count),
      ipLocation: str(raw.ipLocation),
      replies,
    });
  }
  return { items, offset: num(json.data && json.data.offset), rawCount: list.length };
}

/* ------------------------------------------------------------------ */
/* 消息路由                                                            */
/* ------------------------------------------------------------------ */

const handlers = {
  'lr:slot': reserve,
  'lr:limited': (msg) => pauseRequests(msg.retryAfter),

  'lr:previews': (msg) => fetchPreviews(toId(msg.authorId, 'authorId'), toId(msg.postId, 'postId')),
  'lr:detail': (msg) => fetchDetail(toId(msg.authorId, 'authorId'), toId(msg.postId, 'postId')),
  'lr:collectionSimple': (msg) =>
    fetchCollectionSimple(
      toId(msg.authorId, 'authorId'),
      toId(msg.collectionId, 'collectionId'),
      msg.postId === undefined || msg.postId === null ? null : toId(msg.postId, 'postId'),
    ),
  'lr:collectionList': (msg) => fetchCollectionList(toId(msg.authorId, 'authorId')),
  'lr:commentCounts': (msg) => fetchCommentCounts(toId(msg.authorId, 'authorId'), toId(msg.postId, 'postId')),
  'lr:commentList': (msg) =>
    fetchCommentList(
      toId(msg.authorId, 'authorId'),
      toId(msg.postId, 'postId'),
      toPid(msg.pid),
      toOffset(msg.offset),
    ),
};

function errorPayload(err) {
  if (err instanceof LrError) {
    return { code: err.code, message: err.message, status: err.status || 0 };
  }
  return { code: 'UNKNOWN', message: '请求失败，请稍后重试', status: 0 };
}

// Select exactly one matching comment frame in the sender's tab. Only the probe
// can be repeated; a missing response after dispatch does not mean failure.
async function relayReply(msg, sender) {
  const path = /^https:\/\/[\w.-]+\.lofter\.com\/post\/([a-f0-9]+)_([a-f0-9]+)(?:[/?#]|$)/i.exec(sender.url);
  if (!sender.tab || sender.frameId !== 0 || !path) throw Error('Invalid article');
  const article = { authorId: BigInt('0x' + path[1]).toString(), postId: BigInt('0x' + path[2]).toString() };
  if (msg.article?.authorId !== article.authorId || msg.article?.postId !== article.postId)
    throw Error('Article changed');
  const deliver = (payload) => chrome.tabs.sendMessage(sender.tab.id, payload);
  await checkPause();
  if (msg.type === 'lr:probe') {
    const reply = await deliver({ type: 'lr:frameProbe', article }).catch(() => null);
    return reply?.token || null;
  }
  if (
    typeof msg.token !== 'string' ||
    !msg.token ||
    typeof msg.text !== 'string' ||
    !msg.text.trim() ||
    msg.text.length > 400
  )
    throw Error('Invalid reply');
  const { id, authorId, root } = msg.target;
  if (![id, authorId, root].every((x) => typeof x === 'string' && /^[1-9]\d*$/.test(x)))
    throw Error('Invalid target');
  await reserve();
  for (const key of memo.keys()) if (key.includes('/comment/')) memo.delete(key);
  return deliver({
    type: 'lr:framePublish',
    article,
    target: { id, authorId, root },
    text: msg.text,
    token: msg.token,
  });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string' || !msg.type.startsWith('lr:')) {
    return undefined;
  }
  if (!sender || sender.id !== chrome.runtime.id) {
    sendResponse({ ok: false, error: { code: 'FORBIDDEN', message: '来源不受信任', status: 0 } });
    return undefined;
  }
  const handler =
    msg.type === 'lr:probe' || msg.type === 'lr:publish'
      ? (request) => relayReply(request, sender)
      : handlers[msg.type];
  if (!handler) {
    sendResponse({ ok: false, error: { code: 'UNKNOWN_TYPE', message: '不支持的查询类型', status: 0 } });
    return undefined;
  }
  Promise.resolve()
    .then(() => handler(msg))
    .then(
      (data) => sendResponse({ ok: true, data }),
      (err) => sendResponse({ ok: false, error: errorPayload(err) }),
    );
  return true;
});
