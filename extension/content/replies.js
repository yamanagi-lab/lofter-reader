// Only decode data tokens. Never execute the DWR response.
const LR_REPLIES = (() => {
  function parse(text, postId) {
    const callback = /dwr\.engine\._remoteHandleCallback\('1','0',\[((?:s\d+(?:,s\d+)*)?)\]\);\s*$/.exec(
      text,
    );
    if (!callback) throw Error('Invalid comment list');
    const objects = new Map();
    const fields = new Set(
      'id postId pid content publishTime replyToResponseId replyToL2ResponseId anonymousUser publisherMainBlogInfo blogNickName'.split(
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
    const response = await fetch(location.origin + '/dwr/call/plaincall/PostBean.getPostResponses.dwr', {
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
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
      for (let i = 0; i < 10 && !end && items.length < total && !controller.signal.aborted; i++) {
        try {
          pending ??= next().finally(() => {
            pending = null;
          });
          await pending;
        } catch {
          break;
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
  return { parse, create };
})();
