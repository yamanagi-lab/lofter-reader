// Only decode data tokens. Never execute the DWR response.
const LR_REPLIES = (() => {
  function parse(text, postId) {
    const callback = /dwr\.engine\._remoteHandleCallback\('1','0',\[((?:s\d+(?:,s\d+)*)?)\]\);\s*$/.exec(
      text,
    );
    if (!callback) throw Error('Invalid comment list');
    const objects = new Map();
    const fields = new Set(
      'id postId pid content publishTime replyToResponseId replyToL2ResponseId anonymousUser publisherMainBlogInfo blogNickName blogId'.split(
        ' ',
      ),
    );
    const tokens = /"(?:[^"\\]|\\.)*"|\b(s\d+)\.(\w+)=("(?:[^"\\]|\\.)*"|s\d+|\d+|true|false|null);/g;
    for (const [, key, field, value] of text.matchAll(tokens)) {
      if (!fields.has(field)) continue;
      if (!objects.has(key)) objects.set(key, Object.create(null));
      objects.get(key)[field] = value.startsWith('"') ? JSON.parse(value) : value === 'null' ? null : value;
    }
    if (!callback[1]) return [];
    return callback[1].split(',').map((key) => {
      const row = objects.get(key);
      if (!row || row.postId !== String(postId) || !/^\d+$/.test(row.id)) throw Error('Unexpected comment');
      const publisher = objects.get(row.publisherMainBlogInfo);
      return {
        id: row.id,
        authorId: row.anonymousUser === 'true' ? '' : publisher?.blogId,
        pid: row.pid,
        root: row.replyToResponseId,
        target: row.replyToL2ResponseId,
        time: Number(row.publishTime),
        content: row.content,
        author: row.anonymousUser === 'true' ? '匿名用户' : publisher?.blogNickName || 'LOFTER 用户',
      };
    });
  }

  async function page(postId, offset, signal) {
    const gate = await chrome.runtime.sendMessage({ type: 'lr:slot' });
    if (!gate?.ok)
      throw Object.assign(Error(gate?.error?.message || '网络请求已暂停'), {
        code: gate?.error?.code || 'BUSY',
      });
    signal.throwIfAborted();
    const response = await fetch(location.origin + '/dwr/call/plaincall/PostBean.getPostResponses.dwr', {
      method: 'POST',
      credentials: 'omit',
      redirect: 'manual',
      cache: 'no-store',
      referrerPolicy: 'same-origin',
      signal: AbortSignal.any
        ? AbortSignal.any([signal, AbortSignal.timeout(9000)])
        : AbortSignal.timeout(9000),
      body: new URLSearchParams({
        callCount: '1',
        scriptSessionId: '',
        httpSessionId: '',
        'c0-scriptName': 'PostBean',
        'c0-methodName': 'getPostResponses',
        'c0-id': '0',
        'c0-param0': 'number:' + postId,
        'c0-param1': 'number:50',
        'c0-param2': 'number:' + offset,
        batchId: '1',
      }),
    });
    if (response.status === 429 || response.type === 'opaqueredirect') {
      await chrome.runtime.sendMessage({
        type: 'lr:limited',
        retryAfter: response.headers.get('Retry-After'),
      });
      throw Object.assign(Error('检测到访问限制，插件已暂停联网。'), { code: 'RATE_LIMIT' });
    }
    if (!response.ok) throw Error('Comment list unavailable');
    return parse(await response.text(), postId);
  }

  function create({ postId }, load = page) {
    const controller = new AbortController();
    const rows = new Map();
    let offset = 0,
      end = false,
      pending;
    async function next() {
      const batch = await load(postId, offset, controller.signal);
      const size = rows.size;
      for (const r of batch) rows.set(r.id, r);
      if (batch.length && size === rows.size) throw Error('Repeated page');
      offset += batch.length;
      end = batch.length < 50;
    }
    async function get(id, pid, total) {
      id = String(id);
      const collect = () =>
        rows.get(id)?.pid === pid ? [...rows.values()].filter((r) => r.root === id && r.content) : [];
      let items = collect();
      if (!end && items.length < total && !controller.signal.aborted) {
        try {
          pending ??= next().finally(() => {
            pending = null;
          });
          await pending;
        } catch (err) {
          if (err.code === 'RATE_LIMIT' || err.code === 'BUSY') throw err;
        }
        items = collect();
      }
      return items
        .sort((a, b) => a.time - b.time)
        .map((r) => {
          const target = rows.get(r.target);
          return { ...r, to: target?.root === id ? target.author : '' };
        });
    }
    return {
      get,
      get exhausted() {
        return end;
      },
      dispose: () => controller.abort(),
    };
  }
  // Only count rows added above the previous first page. An unrecognized
  // receipt is never a reason to submit the same reply again.
  function matchNew(before, after, target, text) {
    const old = new Set(before.map((row) => row.id));
    const boundary = after.findIndex((row) => old.has(row.id));
    if (boundary < 0) return null;
    const expected = target.id === target.root ? '0' : target.id;
    const plain = (value) =>
      String(value)
        .replace(/<br\s*\/?>/gi, '\n')
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>')
        .replaceAll('&amp;', '&')
        .replaceAll('\r\n', '\n')
        .trim();
    const matches = after
      .slice(0, boundary)
      .filter(
        (row) =>
          row.root === target.root &&
          row.target === expected &&
          (row.content === text || plain(row.content) === text),
      );
    return matches.length === 1 ? { id: matches[0].id } : null;
  }
  async function verifiedSend(postId, target, text, submit) {
    const first = () => page(postId, 0, AbortSignal.timeout(12000));
    let before;
    try {
      before = await first();
    } catch (err) {
      return { error: err.code === 'RATE_LIMIT' ? err.message : '未能核对当前评论，未发送。' };
    }
    const result = await submit().catch((err) =>
      ['BUSY', 'RATE_LIMIT'].includes(err.code) ? { error: err.message } : null,
    );
    if (result || !before.length) return result;
    const after = await first().catch(() => null);
    return after && matchNew(before, after, target, text);
  }
  return { parse, create, matchNew, verifiedSend };
})();
