'use strict';

const ids = /^#([1-9]\d{0,19})\/([1-9]\d{0,19})$/.exec(location.hash);
const SAMPLE = { authorId: ids?.[1], postId: ids?.[2] };

const $ = (id) => document.getElementById(id);

function rawSend(msg) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(msg, (resp) => {
        const le = chrome.runtime.lastError;
        if (le) {
          resolve({ ok: false, error: { code: 'DISCONNECTED', message: le.message || '无法连接后台' } });
          return;
        }
        resolve(resp || { ok: false, error: { code: 'NO_RESPONSE', message: '后台没有返回结果' } });
      });
    } catch (err) {
      resolve({
        ok: false,
        error: { code: 'EXCEPTION', message: String(err && err.message ? err.message : err) },
      });
    }
  });
}

async function api(msg) {
  const resp = await rawSend(msg);
  if (resp && resp.ok) return resp.data;
  const err = new Error((resp && resp.error && resp.error.message) || '请求失败');
  err.code = resp && resp.error && resp.error.code;
  throw err;
}

function el(tag, props, ...children) {
  const node = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else node.setAttribute(k, v === true ? '' : String(v));
    }
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

function addItem(list, item) {
  const { title, api, status, notes = [], timeMs } = item;
  const badge =
    status === 'ok'
      ? el('span', { class: 'dg-badge is-ok', text: '通过' })
      : status === 'bad'
        ? el('span', { class: 'dg-badge is-bad', text: '失败' })
        : status === 'warn'
          ? el('span', { class: 'dg-badge is-warn', text: '注意' })
          : el('span', { class: 'dg-badge is-run', text: '进行中…' });

  const head = el(
    'div',
    { class: 'dg-item-head' },
    el('span', { class: 'dg-item-num', text: String(list.children.length + 1) }),
    el('span', { class: 'dg-item-name', text: title }),
    badge,
  );
  const apiLine = el('div', { class: 'dg-item-api' }, api);
  if (typeof timeMs === 'number') apiLine.append(el('span', { class: 'dg-item-time', text: `${timeMs} ms` }));

  const notesEl = el('ul', { class: 'dg-notes' });
  for (const n of notes) {
    if (n && typeof n === 'object') {
      notesEl.append(
        el('li', { class: n.kind === 'bad' ? 'is-bad' : n.kind === 'info' ? 'is-info' : '', text: n.text }),
      );
    } else {
      notesEl.append(el('li', { text: String(n) }));
    }
  }

  const card = el('article', { class: 'dg-item' }, head, apiLine, notes.length ? notesEl : null);
  list.append(card);
  return { card, badge, apiLine };
}

async function timed(fn) {
  const start = performance.now();
  try {
    const value = await fn();
    return { ok: true, value, ms: Math.round(performance.now() - start) };
  } catch (err) {
    return { ok: false, error: err, ms: Math.round(performance.now() - start) };
  }
}

function errorText(err) {
  return `${err.message || '请求失败'}${err.code ? `（${err.code}）` : ''}`;
}

async function runAll() {
  const btn = $('runBtn');
  const summary = $('summary');
  const summaryText = $('summaryText');
  const summaryTime = $('summaryTime');
  const results = $('results');

  btn.disabled = true;
  results.textContent = '';
  summary.className = 'dg-summary is-running';
  summaryText.textContent = '正在运行自检…';
  summaryTime.textContent = '';
  const t0 = performance.now();

  SAMPLE.collectionId = null;
  let passed = 0;
  let failed = 0;
  const ctx = { detail: null, collections: null, catalog: null, counts: null, testPid: '', testExpected: 0 };

  // ---------- 1. 文章详情 ----------
  {
    const slot = addItem(results, { title: '文章详情', api: 'POST oldapi/post/detail.api', status: 'run' });
    const r = await timed(() => api({ type: 'lr:detail', authorId: SAMPLE.authorId, postId: SAMPLE.postId }));
    if (!r.ok) {
      slot.badge.className = 'dg-badge is-bad';
      slot.badge.textContent = '失败';
      addNotes(slot.card, [{ text: `请求失败：${errorText(r.error)}`, kind: 'bad' }]);
      failed += 1;
    } else {
      const d = r.value;
      ctx.detail = d;
      const notes = [];
      const idOk = d.id === SAMPLE.postId && d.blogId === SAMPLE.authorId;
      notes.push(idOk ? '返回的文章 ID 与作者 ID 和地址换算结果一致' : '返回的 ID 与地址换算结果不一致');
      notes.push(`标题：${d.title || '（无标题）'}`);
      notes.push(
        `作者：${(d.blogInfo && d.blogInfo.blogNickName) || '未知'}（blogName ${(d.blogInfo && d.blogInfo.blogName) || '—'}）`,
      );
      SAMPLE.collectionId = d.collectionId;
      const colOk = !!d.collectionId && !!d.postCollection;
      if (colOk)
        notes.push(
          `文章标注合集：${d.postCollection.name}（ID ${d.collectionId}，标注 ${d.postCollection.postCount} 项）`,
        );
      else notes.push(d.collectionId ? '文章仅提供合集 ID' : '文章未标注合集');
      const pass = idOk;
      slot.badge.className = `dg-badge ${pass ? 'is-ok' : 'is-bad'}`;
      slot.badge.textContent = pass ? '通过' : '失败';
      slot.apiLine.append(el('span', { class: 'dg-item-time', text: `${r.ms} ms` }));
      addNotes(
        slot.card,
        notes.map((t) => ({ text: t, kind: pass ? '' : 'bad' })),
      );
      if (pass) passed += 1;
      else failed += 1;
    }
  }

  // ---------- 2. 作者合集列表 ----------
  {
    const slot = addItem(results, {
      title: '作者合集列表（按需）',
      api: 'POST v1.1/postCollection.api · getCollectionList',
      status: 'run',
    });
    const r = await timed(() => api({ type: 'lr:collectionList', authorId: SAMPLE.authorId }));
    if (!r.ok) {
      slot.badge.className = 'dg-badge is-bad';
      slot.badge.textContent = '失败';
      addNotes(slot.card, [{ text: `请求失败：${errorText(r.error)}`, kind: 'bad' }]);
      failed += 1;
    } else {
      const collections = r.value.collections || [];
      ctx.collections = collections;
      const hasCurrent = collections.some((c) => String(c.id) === SAMPLE.collectionId);
      const pass = !SAMPLE.collectionId || hasCurrent;
      slot.badge.className = `dg-badge ${pass ? 'is-ok' : 'is-bad'}`;
      slot.badge.textContent = pass ? '通过' : '失败';
      slot.apiLine.append(el('span', { class: 'dg-item-time', text: `${r.ms} ms` }));
      const notes = [
        `返回 ${collections.length} 个合集：${collections.map((c) => `${c.name || '未命名'}（${c.postCount}）`).join('、') || '无'}`,
      ];
      if (SAMPLE.collectionId) notes.push(hasCurrent ? '包含当前文章所属合集' : '未包含当前文章所属合集');
      addNotes(
        slot.card,
        notes.map((t) => ({ text: t, kind: pass ? '' : 'bad' })),
      );
      if (pass) passed += 1;
      else failed += 1;
    }
  }

  // ---------- 3. 合集目录 ----------
  if (!SAMPLE.collectionId) {
    addItem(results, { title: '合集目录', api: '未取得合集 ID，已跳过', status: 'warn' });
  } else {
    const slot = addItem(results, {
      title: '合集目录与当前章',
      api: 'POST v1.1/postCollection.api · getCollectionSimple',
      status: 'run',
    });
    const r = await timed(() =>
      api({
        type: 'lr:collectionSimple',
        authorId: SAMPLE.authorId,
        collectionId: SAMPLE.collectionId,
        postId: SAMPLE.postId,
      }),
    );
    if (!r.ok) {
      slot.badge.className = 'dg-badge is-bad';
      slot.badge.textContent = '失败';
      addNotes(slot.card, [{ text: `请求失败：${errorText(r.error)}`, kind: 'bad' }]);
      failed += 1;
    } else {
      const c = r.value;
      ctx.catalog = c;
      const items = c.items || [];
      const idx = c.currentIndex;
      const current = idx >= 0 ? items[idx] : null;
      const prev = idx > 0 ? items[idx - 1] : null;
      const next = idx >= 0 && idx < items.length - 1 ? items[idx + 1] : null;
      const pass =
        !c.truncated &&
        !!current &&
        current.postId === SAMPLE.postId &&
        items.length > 0 &&
        c.collection &&
        String(c.collection.id) === SAMPLE.collectionId;
      slot.badge.className = `dg-badge ${pass ? 'is-ok' : 'is-bad'}`;
      slot.badge.textContent = pass ? '通过' : '失败';
      slot.apiLine.append(el('span', { class: 'dg-item-time', text: `${r.ms} ms` }));
      const notes = [];
      if (c.truncated) {
        notes.push(`目录未核全，已加载 ${items.length} 项。请稍后重新自检。`);
      } else {
        notes.push(`合集：${c.collection.name} · 共 ${items.length} 项（标注 ${c.collection.postCount}）`);
        if (current) notes.push(`当前文章位于第 ${idx + 1} 项：${current.title || '（无标题）'}`);
        if (prev) notes.push(`上一项：第 ${idx} 项 · ${prev.title || '（无标题）'}`);
        if (next) notes.push(`下一项：第 ${idx + 2} 项 · ${next.title || '（无标题）'}`);
      }
      addNotes(slot.card, notes);
      if (pass) passed += 1;
      else failed += 1;
    }
  }

  // ---------- 4. 段评计数 ----------
  {
    const slot = addItem(results, {
      title: '段评计数',
      api: 'GET comment/pCommentCounts.json',
      status: 'run',
    });
    const r = await timed(() =>
      api({ type: 'lr:commentCounts', authorId: SAMPLE.authorId, postId: SAMPLE.postId }),
    );
    if (!r.ok) {
      slot.badge.className = 'dg-badge is-bad';
      slot.badge.textContent = '失败';
      addNotes(slot.card, [{ text: `请求失败：${errorText(r.error)}`, kind: 'bad' }]);
      failed += 1;
    } else {
      const data = r.value;
      ctx.counts = data;
      const pids = Object.keys(data.counts || {});
      let testPid = '';
      let testExpected = 0;
      if (pids.length) {
        testPid = pids[0];
        testExpected = data.counts[testPid];
      }
      ctx.testPid = testPid;
      ctx.testExpected = testExpected;
      const pass = data.total >= 0 && (data.total === 0 || pids.length > 0);
      slot.badge.className = `dg-badge ${pass ? 'is-ok' : 'is-warn'}`;
      slot.badge.textContent = pass ? '通过' : '注意';
      slot.apiLine.append(el('span', { class: 'dg-item-time', text: `${r.ms} ms` }));
      const notes = [
        `接口返回 ${data.listed} 条计数记录，其中 ${data.paragraphs} 个段落 count>0，评论合计 ${data.total} 条`,
      ];
      if (testPid) notes.push(`将用段落 ${testPid} 验证详情接口（计数 ${testExpected}）`);
      addNotes(slot.card, notes);
      if (pass) passed += 1;
      else failed += 1;
    }
  }

  // ---------- 5. 段评详情与翻页 ----------
  {
    const pid = ctx.testPid;
    const expected = ctx.testExpected;
    const slot = addItem(results, {
      title: '段评详情与翻页',
      api: `GET comment/pCommentList.json?pid=${pid || '—'}`,
      status: 'run',
    });
    if (!pid) {
      slot.badge.className = 'dg-badge is-warn';
      slot.badge.textContent = '跳过';
      addNotes(slot.card, [{ text: '没有可用于验证的段落评论', kind: 'info' }]);
    } else {
      const start = performance.now();
      const all = [];
      const seen = new Set();
      let offset = 0;
      let pages = 0;
      let rawTotal = 0;
      let failure = null;
      let firstAuthor = '';
      let tailCount = 0;
      try {
        while (pages < 30) {
          const page = await api({
            type: 'lr:commentList',
            authorId: SAMPLE.authorId,
            postId: SAMPLE.postId,
            pid,
            offset,
          });
          const items = page.items || [];
          if (items.length === 0) break;
          rawTotal += items.length;
          for (const c of items) {
            if (!seen.has(c.id)) {
              seen.add(c.id);
              all.push(c);
            }
          }
          if (!firstAuthor && items[0]) firstAuthor = items[0].author;
          offset += items.length;
          pages += 1;
          if (expected > 0 && all.length >= expected) break;
        }
        // 越界 offset 应返回 0 条
        const tail = await api({
          type: 'lr:commentList',
          authorId: SAMPLE.authorId,
          postId: SAMPLE.postId,
          pid,
          offset: expected > 0 ? expected : offset,
        });
        tailCount = (tail.items || []).length;
      } catch (err) {
        failure = err;
      }
      const ms = Math.round(performance.now() - start);
      if (failure) {
        slot.badge.className = 'dg-badge is-bad';
        slot.badge.textContent = '失败';
        slot.apiLine.append(el('span', { class: 'dg-item-time', text: `${ms} ms` }));
        addNotes(slot.card, [{ text: `请求失败：${errorText(failure)}`, kind: 'bad' }]);
        failed += 1;
      } else {
        const pass = expected > 0 ? all.length >= expected && tailCount === 0 : all.length > 0;
        slot.badge.className = `dg-badge ${pass ? 'is-ok' : 'is-bad'}`;
        slot.badge.textContent = pass ? '通过' : '失败';
        slot.apiLine.append(el('span', { class: 'dg-item-time', text: `${ms} ms` }));
        const notes = [
          `预期 ${expected} 条，按 offset 翻页取回 ${all.length} 条（原始 ${rawTotal} 条，跨页去重后 ${seen.size} 条，共请求 ${pages + 1} 次）`,
          `越界 offset=${expected} 返回 ${tailCount} 条`,
        ];
        if (firstAuthor) notes.push(`首条评论作者：${firstAuthor}`);
        if (all.length > expected)
          notes.push({
            text: `取回数量多于计数（${all.length} > ${expected}），请留意计数延迟`,
            kind: 'info',
          });
        addNotes(slot.card, notes);
        if (pass) passed += 1;
        else failed += 1;
      }
    }
  }

  // ---------- 6. 白名单与参数校验 ----------
  {
    const slot = addItem(results, {
      title: '后台白名单与参数校验',
      api: '未预设类型 / 非法 ID 应被后台拒绝',
      status: 'run',
    });
    const start = performance.now();
    const r1 = await rawSend({ type: 'lr:fetchAnything', url: 'https://example.com/' });
    const r2 = await rawSend({ type: 'lr:detail', authorId: 'abc', postId: '1' });
    const r3 = await rawSend({
      type: 'lr:commentList',
      authorId: SAMPLE.authorId,
      postId: SAMPLE.postId,
      pid: '../evil',
      offset: 0,
    });
    const r4 = await rawSend({
      type: 'lr:commentList',
      authorId: SAMPLE.authorId,
      postId: SAMPLE.postId,
      pid: 'p_test',
      offset: -1,
    });
    const ms = Math.round(performance.now() - start);
    const checks = [
      ['未预设查询类型被拒绝', !r1.ok && r1.error && r1.error.code === 'UNKNOWN_TYPE', r1],
      ['非数字 authorId 被拒绝', !r2.ok && r2.error && r2.error.code === 'BAD_PARAM', r2],
      ['非法段落 ID 被拒绝', !r3.ok && r3.error && r3.error.code === 'BAD_PARAM', r3],
      ['负 offset 被拒绝', !r4.ok && r4.error && r4.error.code === 'BAD_PARAM', r4],
    ];
    const pass = checks.every((c) => c[1]);
    slot.badge.className = `dg-badge ${pass ? 'is-ok' : 'is-bad'}`;
    slot.badge.textContent = pass ? '通过' : '失败';
    slot.apiLine.append(el('span', { class: 'dg-item-time', text: `${ms} ms` }));
    addNotes(
      slot.card,
      checks.map(([label, ok, resp]) => ({
        text: `${label}：${ok ? '是' : '否'}${resp && resp.error ? `（${resp.error.code}）` : ''}`,
        kind: ok ? '' : 'bad',
      })),
    );
    if (pass) passed += 1;
    else failed += 1;
  }

  const totalMs = Math.round(performance.now() - t0);
  const total = passed + failed;
  if (failed === 0) {
    summary.className = 'dg-summary is-ok';
    summaryText.textContent = `全部通过 · ${passed} / ${total} 项`;
  } else {
    summary.className = 'dg-summary is-bad';
    summaryText.textContent = `${failed} 项未通过 · 通过 ${passed} / ${total}`;
  }
  summaryTime.textContent = `本次耗时 ${totalMs} ms · ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`;
  btn.disabled = false;
}

function addNotes(card, notes) {
  if (!notes || !notes.length) return;
  let ul = card.querySelector('.dg-notes');
  if (!ul) {
    ul = el('ul', { class: 'dg-notes' });
    card.append(ul);
  }
  for (const n of notes) {
    if (n && typeof n === 'object') {
      ul.append(
        el('li', { class: n.kind === 'bad' ? 'is-bad' : n.kind === 'info' ? 'is-info' : '', text: n.text }),
      );
    } else {
      ul.append(el('li', { text: String(n) }));
    }
  }
}

$('runBtn').addEventListener('click', () => {
  if (!$('runBtn').disabled) runAll();
});

if (ids) runAll();
else {
  $('runBtn').disabled = true;
  $('summaryText').textContent = '请在文章页通过扩展弹窗打开自检';
}
