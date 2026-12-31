'use strict';

/**
 * LOFTER 阅读增强 · 内容脚本
 *
 * 只增强「用户已经能正常阅读」的文章页：
 *  - 从地址解析作者 ID / 文章 ID（十六进制转十进制），再由后台向 api.lofter.com 只读查询；
 *  - 目录、段评都只是原网页之上的补充侧栏，不替换正文、不改作者排版；
 *  - 评论与计数只在当前页面内存中保留；阅读进度可选存到本机 chrome.storage.local；
 *  - 退出增强模式时移除新增控件、气泡与样式。
 */
(() => {
  /* ================================================================ */
  /* 常量与基础工具                                                     */
  /* ================================================================ */

  const HOST_ID = 'lofter-reader-host';
  const PAGE_STYLE_ID = 'lofter-reader-page-style';

  const SETTINGS_KEY = 'lr.settings.v1';
  const RESUME_PREFIX = 'lr.resume.v1.';
  const SESSION_RESUME_TARGET = 'lr.v1.resumeTarget';
  const SESSION_NAV_FROM_TOC = 'lr.v1.navFromToc';
  const SESSION_DISABLED = 'lr.v1.disabled';

  const NARROW_QUERY = '(max-width: 1399px)';
  const ID_RE = /^[1-9]\d{0,19}$/;
  const PID_RE = /^p_[A-Za-z0-9_]{1,64}$/;

  const ARTICLE_PATH_RE = /^\/post\/([0-9a-f]+)_([0-9a-f]+)\/?$/i;

  const { SHADOW_HTML, PAGE_CSS } = LR_VIEW;

  /* ================================================================ */
  /* 全局状态                                                          */
  /* ================================================================ */

  let enabled = false;
  let mounted = false;
  let reading;
  let host = null;
  let shadow = null;
  let pageStyle = null;
  let refs = {};
  let uiCleanup = [];
  let S = null; // 当前文章状态
  let settings = { resumeEnabled: true };
  let urlWatchTimer = null;
  let scrollSaveTimer = null;
  let noticeTimer = null;
  let lastHref = location.href;

  /* ================================================================ */
  /* 小工具                                                            */
  /* ================================================================ */

  function h(tag, props, ...children) {
    const el = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v === null || v === undefined || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k === 'dataset') Object.assign(el.dataset, v);
        else if (k.startsWith('on') && typeof v === 'function')
          el.addEventListener(k.slice(2).toLowerCase(), v);
        else el.setAttribute(k, v === true ? '' : String(v));
      }
    }
    for (const c of children.flat(Infinity)) {
      if (c === null || c === undefined || c === false) continue;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  }

  function send(type, payload = {}) {
    return new Promise((resolve, reject) => {
      let settled = false;
      try {
        chrome.runtime.sendMessage({ type, ...payload }, (resp) => {
          settled = true;
          const le = chrome.runtime.lastError;
          if (le) {
            reject(Object.assign(new Error('无法连接扩展后台，请刷新页面后重试'), { code: 'DISCONNECTED' }));
            return;
          }
          if (!resp) {
            reject(Object.assign(new Error('扩展后台没有返回结果'), { code: 'NO_RESPONSE' }));
            return;
          }
          if (resp.ok) {
            resolve(resp.data);
            return;
          }
          const e = resp.error || {};
          if (e.code === 'RATE_LIMIT' && mounted) showNotice(e.message);
          reject(
            Object.assign(new Error(e.message || '请求失败，请稍后重试'), {
              code: e.code || 'UNKNOWN',
              status: e.status || 0,
            }),
          );
        });
      } catch (err) {
        if (!settled)
          reject(Object.assign(new Error('扩展已更新，请刷新页面后重试'), { code: 'CONTEXT_INVALIDATED' }));
      }
    });
  }

  function parseArticleUrl(href) {
    let u;
    try {
      u = new URL(href);
    } catch (err) {
      return null;
    }
    if (u.protocol !== 'https:') return null;
    if (!/(^|\.)lofter\.com$/i.test(u.hostname)) return null;
    const m = ARTICLE_PATH_RE.exec(u.pathname);
    if (!m) return null;
    try {
      const authorId = BigInt('0x' + m[1]).toString(10);
      const postId = BigInt('0x' + m[2]).toString(10);
      if (!ID_RE.test(authorId) || !ID_RE.test(postId)) return null;
      return {
        authorId,
        postId,
        subdomain: u.hostname.split('.')[0],
        key: `${authorId}:${postId}`,
      };
    } catch (err) {
      return null;
    }
  }

  function toHex(id) {
    try {
      return BigInt(id).toString(16);
    } catch (err) {
      return '';
    }
  }

  function normText(text) {
    return String(text || '').replace(/[\s\u3000\u00a0\u200b-\u200d\ufeff]+/g, '');
  }

  function isNarrow() {
    try {
      return window.matchMedia(NARROW_QUERY).matches;
    } catch (err) {
      return window.innerWidth <= 1399;
    }
  }

  function sessionGet(key) {
    try {
      return sessionStorage.getItem(key);
    } catch (err) {
      return null;
    }
  }
  function sessionSet(key, value) {
    try {
      sessionStorage.setItem(key, value);
    } catch (err) {
      /* 存储不可用时静默降级 */
    }
  }
  function sessionRemove(key) {
    try {
      sessionStorage.removeItem(key);
    } catch (err) {
      /* noop */
    }
  }
  function sessionGetJson(key) {
    try {
      const raw = sessionStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (err) {
      return null;
    }
  }
  function sessionSetJson(key, value) {
    try {
      sessionStorage.setItem(key, JSON.stringify(value));
    } catch (err) {
      /* noop */
    }
  }

  function storageGet(keys) {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get(keys, (val) => resolve(val || {}));
      } catch (err) {
        resolve({});
      }
    });
  }
  function storageSet(obj) {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.set(obj, () => {
          void chrome.runtime.lastError;
          resolve();
        });
      } catch (err) {
        resolve();
      }
    });
  }
  function storageRemove(keys) {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.remove(keys, () => {
          void chrome.runtime.lastError;
          resolve();
        });
      } catch (err) {
        resolve();
      }
    });
  }

  function resumeKey(collectionId) {
    return `${RESUME_PREFIX}${collectionId}`;
  }

  function formatTime(ms) {
    const n = Number(ms);
    if (!Number.isFinite(n) || n <= 0) return '';
    const d = new Date(n);
    if (Number.isNaN(d.getTime())) return '';
    const now = new Date();
    const pad = (x) => String(x).padStart(2, '0');
    const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    if (d.getFullYear() === now.getFullYear()) return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${time}`;
    return `${date} ${time}`;
  }

  function avatarColor(name) {
    let hash = 0;
    const s = String(name || '');
    for (let i = 0; i < s.length; i += 1) hash = (hash * 31 + s.charCodeAt(i)) >>> 0;
    const hue = hash % 360;
    return `hsl(${hue} 38% 52%)`;
  }

  function initialOf(name) {
    const s = String(name || '').trim();
    if (!s) return '?';
    try {
      const first = Array.from(s)[0] || '?';
      return first.toUpperCase();
    } catch (err) {
      return s[0].toUpperCase();
    }
  }

  /* ================================================================ */
  /* 页面 DOM 操作：段落识别、气泡、样式                                 */
  /* ================================================================ */

  function buildContentIndex(contentHtml) {
    const map = new Map();
    if (!contentHtml || typeof contentHtml !== 'string') return map;
    try {
      const doc = new DOMParser().parseFromString(contentHtml, 'text/html');
      const nodes = doc.querySelectorAll('[id]');
      for (const el of nodes) {
        if (!PID_RE.test(el.id)) continue;
        map.set(el.id, map.has(el.id) ? null : normText(el.textContent));
      }
    } catch (err) {
      map.clear();
    }
    return map;
  }

  function isInOurHost(el) {
    try {
      return !!(host && host.contains(el));
    } catch (err) {
      return false;
    }
  }

  function isVisibleEl(el) {
    if (!(el instanceof HTMLElement)) return false;
    const rects = el.getClientRects();
    if (!rects || rects.length === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  /** 收集页面上所有可见的 p_ 段落，返回 pid -> [元素] */
  function collectVisibleParagraphs() {
    const map = new Map();
    const nodes = document.querySelectorAll('[id^="p_"]');
    for (const el of nodes) {
      if (!(el instanceof HTMLElement)) continue;
      if (el.id.length > 70 || !PID_RE.test(el.id)) continue;
      if (isInOurHost(el)) continue;
      if (!isVisibleEl(el)) continue;
      let arr = map.get(el.id);
      if (!arr) {
        arr = [];
        map.set(el.id, arr);
      }
      arr.push(el);
    }
    return map;
  }

  function hasAnyParagraph() {
    const nodes = document.querySelectorAll('[id^="p_"]');
    for (const el of nodes) {
      if (el instanceof HTMLElement && PID_RE.test(el.id) && !isInOurHost(el) && isVisibleEl(el)) return true;
    }
    return false;
  }

  function waitFor(fn, timeout = 12000, interval = 150) {
    return new Promise((resolve) => {
      if (fn()) {
        resolve(true);
        return;
      }
      const start = Date.now();
      const timer = setInterval(() => {
        if (fn()) {
          clearInterval(timer);
          resolve(true);
        } else if (Date.now() - start >= timeout) {
          clearInterval(timer);
          resolve(false);
        }
      }, interval);
    });
  }

  function waitForParagraphs(timeout) {
    return waitFor(hasAnyParagraph, timeout);
  }

  function findPageParaEl(pid) {
    if (!PID_RE.test(pid)) return null;
    const nodes = document.querySelectorAll(`[id="${pid}"]`);
    for (const el of nodes) {
      if (!(el instanceof HTMLElement)) continue;
      if (isInOurHost(el)) continue;
      if (!isVisibleEl(el)) continue;
      return el;
    }
    return null;
  }

  function pageParagraphEls() {
    const result = [];
    const nodes = document.querySelectorAll('[id^="p_"]');
    for (const el of nodes) {
      if (!(el instanceof HTMLElement)) continue;
      if (!PID_RE.test(el.id)) continue;
      if (isInOurHost(el)) continue;
      if (!isVisibleEl(el)) continue;
      result.push(el);
    }
    return result;
  }

  function injectPageStyle() {
    if (pageStyle && pageStyle.isConnected) return;
    pageStyle = document.getElementById(PAGE_STYLE_ID);
    if (!pageStyle) {
      pageStyle = document.createElement('style');
      pageStyle.id = PAGE_STYLE_ID;
      (document.head || document.documentElement).appendChild(pageStyle);
    }
    pageStyle.textContent = PAGE_CSS + LR_READING.css;
  }

  function removePageStyle() {
    if (pageStyle && pageStyle.isConnected) pageStyle.remove();
    const existing = document.getElementById(PAGE_STYLE_ID);
    if (existing) existing.remove();
    pageStyle = null;
  }

  function clearActiveHighlight(s) {
    if (!s) return;
    if (s.activePid) {
      const el = s.paraEls.get(s.activePid);
      if (el) el.classList.remove('lr-para-active');
    }
    for (const b of s.bubbles.values()) b.setAttribute('aria-pressed', 'false');
  }

  function removeAllBubbles(s) {
    if (!s) return;
    for (const b of s.bubbles.values()) {
      if (b && b.isConnected) b.remove();
    }
    s.bubbles.clear();
    s.paraEls.clear();
  }

  function makeBubble(s, pid, count) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'lr-pbubble';
    b.dataset.lrPid = pid;
    b.textContent = String(count);
    b.title = `查看本段评论（${count} 条）`;
    b.setAttribute('aria-label', `查看本段评论，共 ${count} 条`);
    b.setAttribute('aria-pressed', s.activePid === pid ? 'true' : 'false');
    b.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (S !== s || !s.commentsEnabled) return;
      onBubbleClick(s, pid);
    });
    return b;
  }

  function attachBubbles(s) {
    removeAllBubbles(s);
    s.skipped = [];
    if (!s.counts) return;
    const pageMap = collectVisibleParagraphs();
    let attached = 0;

    for (const [pid, count] of Object.entries(s.counts.counts)) {
      const els = pageMap.get(pid) || [];
      if (els.length === 0) {
        s.skipped.push([pid, 'missing']);
        continue;
      }
      if (els.length > 1) {
        s.skipped.push([pid, 'duplicate']);
        continue;
      }
      const el = els[0];
      if (!/^(P|DIV|BLOCKQUOTE|LI)$/.test(el.tagName)) {
        s.skipped.push([pid, 'not-paragraph']);
        continue;
      }
      const apiText = s.contentIndex.get(pid);
      if (typeof apiText !== 'string') {
        s.skipped.push([pid, 'unverified']);
        continue;
      }
      if (normText(el.textContent) !== apiText) {
        s.skipped.push([pid, 'changed']);
        continue;
      }
      const bubble = makeBubble(s, pid, count);
      el.appendChild(bubble);
      s.bubbles.set(pid, bubble);
      s.paraEls.set(pid, el);
      attached += 1;
    }

    if (host) {
      host.dataset.lrAttached = String(attached);
      host.dataset.lrSkipped = String(s.skipped.length);
    }
    if (s.skipped.length) {
      try {
        console.info('[LOFTER 阅读增强] 以下段落未能唯一定位，已跳过：', s.skipped);
      } catch (err) {
        /* noop */
      }
    }

    // 如仍在查看某段评论，恢复高亮
    if (s.activePid) {
      const el = s.paraEls.get(s.activePid);
      if (el) {
        el.classList.add('lr-para-active');
        const b = s.bubbles.get(s.activePid);
        if (b) {
          b.setAttribute('aria-pressed', 'true');
          s.lastBubble = b;
        }
      } else {
        closeComments({ returnFocus: false });
      }
    }
  }

  function paragraphQuote(s, pid, el) {
    const apiText = s.contentIndex.get(pid);
    let text = '';
    if (apiText !== undefined) {
      text = apiText;
    } else if (el) {
      const clone = el.cloneNode(true);
      clone.querySelectorAll('.lr-pbubble').forEach((n) => n.remove());
      text = (clone.textContent || '').replace(/\s+/g, ' ').trim();
    }
    if (!text) {
      if (el && el.querySelector('img, video, picture')) return '（图片段落）';
      return '';
    }
    // 用原文（未压缩空白）展示更自然
    if (el) {
      const clone = el.cloneNode(true);
      clone.querySelectorAll('.lr-pbubble').forEach((n) => n.remove());
      const raw = (clone.textContent || '').replace(/\s+/g, ' ').trim();
      if (raw) text = raw;
    }
    const chars = Array.from(text);
    if (chars.length > 110) return `${chars.slice(0, 110).join('')}…`;
    return text;
  }

  function topVisiblePid() {
    const lineY = window.innerHeight * 0.32;
    let best = null;
    let bestTop = -Infinity;
    let firstVisible = '';
    const nodes = document.querySelectorAll('[id^="p_"]');
    for (const el of nodes) {
      if (!(el instanceof HTMLElement)) continue;
      if (!PID_RE.test(el.id)) continue;
      if (isInOurHost(el)) continue;
      if (!isVisibleEl(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.bottom < 0 || r.top > window.innerHeight) continue;
      if (!firstVisible) firstVisible = el.id;
      if (r.top <= lineY && r.bottom >= 0 && r.top > bestTop) {
        bestTop = r.top;
        best = el.id;
      }
    }
    return best || firstVisible || '';
  }

  /* ================================================================ */
  /* 界面挂载 / 卸载                                                    */
  /* ================================================================ */

  function mountUI() {
    if (mounted && host && host.isConnected) return;
    uiCleanup = [];
    host = document.createElement('div');
    host.id = HOST_ID;
    host.setAttribute('data-lr-host', '1');
    shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = SHADOW_HTML;

    refs = {
      wrap: shadow.querySelector('.lr-toolbar-wrap'),
      resume: shadow.querySelector('.lr-resume'),
      resumeMain: shadow.querySelector('.lr-resume-main'),
      resumeClear: shadow.querySelector('.lr-resume-clear'),
      resumeEyebrow: shadow.querySelector('.lr-resume-eyebrow'),
      resumeTitle: shadow.querySelector('.lr-resume-title'),
      notice: shadow.querySelector('.lr-notice'),
      tocBtn: shadow.querySelector('.lr-toc-btn'),
      cmtBtn: shadow.querySelector('.lr-cmt-btn'),
      exitBtn: shadow.querySelector('.lr-exit-btn'),
      tocPanel: shadow.querySelector('.lr-toc'),
      tocName: shadow.querySelector('.lr-toc-name'),
      tocMeta: shadow.querySelector('.lr-toc-meta'),
      tocClose: shadow.querySelector('.lr-toc-close'),
      tocBody: shadow.querySelector('.lr-toc-body'),
      tocState: shadow.querySelector('.lr-toc-state'),
      tocList: shadow.querySelector('.lr-toc-list'),
      othersBtn: shadow.querySelector('.lr-others-btn'),
      others: shadow.querySelector('.lr-others'),
      cmtPanel: shadow.querySelector('.lr-cmt'),
      cmtTitle: shadow.querySelector('.lr-cmt-title'),
      cmtClose: shadow.querySelector('.lr-cmt-close'),
      cmtQuote: shadow.querySelector('.lr-cmt-quote'),
      cmtBody: shadow.querySelector('.lr-cmt-body'),
    };

    const on = (target, type, fn, opts) => {
      target.addEventListener(type, fn, opts);
      uiCleanup.push(() => target.removeEventListener(type, fn, opts));
    };

    refs.tocBtn.addEventListener('click', onTocButtonClick);
    refs.cmtBtn.addEventListener('click', onCmtButtonClick);
    refs.exitBtn.addEventListener('click', () => disableEnhancement());
    refs.tocClose.addEventListener('click', () => closeToc({ returnFocus: true }));
    refs.cmtClose.addEventListener('click', () => closeComments({ returnFocus: true }));
    refs.othersBtn.addEventListener('click', onOthersToggle);
    refs.resumeMain.addEventListener('click', onResumeMainClick);
    refs.resumeClear.addEventListener('click', onResumeClearClick);

    on(window, 'keydown', onKeyDown, true);
    on(window, 'resize', onWindowResize, { passive: true });
    for (const type of ['wheel', 'touchmove', 'keydown', 'pointerdown']) {
      on(window, type, markReadingIntent, { passive: true, capture: true });
    }
    on(window, 'scroll', onScroll, { passive: true });
    on(window, 'pagehide', onPageLeave);
    on(document, 'visibilitychange', onVisibilityChange);
    on(window, 'popstate', checkUrlChange);
    on(window, 'hashchange', checkUrlChange);
    on(window, 'pageshow', onPageShow);

    (document.body || document.documentElement).appendChild(host);
    mounted = true;
    reading = LR_READING.mount({
      host,
      shadow,
      on,
      notice: showNotice,
      anchor: () => findPageParaEl(topVisiblePid()),
      getTitle: () => S?.detail?.title,
      closePanels: () => {
        if (S?.tocOpen) closeToc();
        if (S?.listPid) closeComments();
      },
    });
  }

  function unmountUI() {
    for (const off of uiCleanup) {
      try {
        off();
      } catch (err) {
        /* noop */
      }
    }
    uiCleanup = [];
    if (noticeTimer) {
      clearTimeout(noticeTimer);
      noticeTimer = null;
    }
    if (host) host.remove();
    host = null;
    shadow = null;
    refs = {};
    mounted = false;
    removePageStyle();
  }

  function showNotice(text, actions = [], opts = {}) {
    if (!refs.notice) return;
    if (noticeTimer) {
      clearTimeout(noticeTimer);
      noticeTimer = null;
    }
    const notice = refs.notice;
    notice.textContent = '';
    notice.append(h('span', { class: 'lr-notice-text', text }));
    for (const action of actions) {
      notice.append(
        h('button', {
          class: 'lr-notice-action',
          type: 'button',
          text: action.label,
          onclick: () => action.onClick && action.onClick(),
        }),
      );
    }
    notice.append(
      h('button', {
        class: 'lr-notice-close',
        type: 'button',
        'aria-label': '关闭提示',
        text: '✕',
        onclick: hideNotice,
      }),
    );
    notice.hidden = false;
    if (opts.autoHide) {
      noticeTimer = setTimeout(() => {
        noticeTimer = null;
        hideNotice();
      }, opts.autoHide);
    }
  }

  function hideNotice() {
    if (noticeTimer) {
      clearTimeout(noticeTimer);
      noticeTimer = null;
    }
    if (refs.notice) {
      refs.notice.hidden = true;
      refs.notice.textContent = '';
    }
  }

  function showResumeCard(eyebrow, title) {
    if (!refs.resume) return;
    refs.resumeEyebrow.textContent = eyebrow;
    refs.resumeTitle.textContent = title;
    refs.resumeTitle.title = title;
    refs.resume.hidden = false;
  }

  function hideResumeCard() {
    if (refs.resume) refs.resume.hidden = true;
  }

  /* ================================================================ */
  /* 状态对象                                                          */
  /* ================================================================ */

  function createState(article) {
    return {
      article,
      detail: null,
      detailStatus: 'idle', // idle | loading | ok | error
      detailError: null,
      detailSeq: 0,
      contentIndex: new Map(),

      collection: null,
      chapters: [],
      currentIndex: -1,
      tocStatus: 'idle', // idle | loading | ok | error
      tocError: null,
      tocSeq: 0,
      tocOpen: false,
      others: { open: false, status: 'idle', items: null, error: null },

      commentsEnabled: false,
      counts: null,
      countsLoading: false,
      countsError: null,
      countsSeq: 0,
      paraEls: new Map(),
      bubbles: new Map(),
      skipped: [],
      reconcileTimer: null,

      activePid: null,
      lastBubble: null,
      listSeq: 0,
      listPid: null,
      listStatus: 'idle', // idle | loading | ok | error
      listError: null,
      listItems: [],
      listExpected: 0,
      listPartialError: null,
      listQuote: '',

      resumeKey: null,
      resumeRecord: null,
      readingStarted: false,
      intentUntil: 0,
      resumeSeq: 0,
      suppressSaveUntil: 0,
      lastSavedSig: '',
      lastPanel: null,
    };
  }

  /* ================================================================ */
  /* 工具栏刷新                                                        */
  /* ================================================================ */

  function updateToolbar() {
    if (!mounted || !refs.tocBtn) return;
    const s = S;
    if (!s) {
      refs.tocBtn.hidden = true;
      refs.cmtBtn.hidden = true;
      if (host) host.dataset.lrState = 'no-article';
      return;
    }

    const dStatus = s.detailStatus;
    const hasCollection = !!(s.detail && s.detail.collectionId);
    const tocVisible = dStatus !== 'ok' || hasCollection;
    refs.tocBtn.hidden = !tocVisible;
    refs.tocBtn.classList.toggle('is-error', dStatus === 'error');
    refs.tocBtn.setAttribute('aria-pressed', s.tocOpen ? 'true' : 'false');
    refs.tocBtn.disabled = dStatus === 'loading';
    refs.tocBtn.title =
      dStatus === 'error'
        ? `目录信息加载失败，点击重试${s.detailError ? `：${s.detailError.message}` : ''}`
        : s.tocOpen
          ? '关闭目录'
          : '打开合集目录';

    const cError = !!s.countsError;
    const cmtPressed = s.commentsEnabled && !cError;
    refs.cmtBtn.setAttribute('aria-pressed', cmtPressed ? 'true' : 'false');
    refs.cmtBtn.classList.toggle('is-error', cError);
    refs.cmtBtn.disabled = s.countsLoading || dStatus === 'loading';
    refs.cmtBtn.title =
      dStatus === 'error'
        ? '正文校验失败，点击重新读取文章'
        : dStatus === 'loading'
          ? '正在核对正文…'
          : cError
            ? `段评加载失败，点击重试${s.countsError ? `：${s.countsError.message}` : ''}`
            : s.commentsEnabled
              ? '关闭段评（移除气泡与侧栏）'
              : s.countsLoading
                ? '正在读取段评…'
                : '显示段评气泡';

    const label = refs.cmtBtn.querySelector('.lr-tbtn-label');
    const spin = refs.cmtBtn.querySelector('.lr-spin');
    if (s.countsLoading) {
      if (!spin) {
        const sp = h('span', { class: 'lr-spin', 'aria-hidden': 'true' });
        refs.cmtBtn.insertBefore(sp, label || null);
      }
      if (label) label.textContent = '读取中';
    } else {
      if (spin) spin.remove();
      if (label) label.textContent = '段评';
    }

    if (refs.wrap) {
      const cmtOpen = !!(refs.cmtPanel && !refs.cmtPanel.hidden);
      refs.wrap.classList.toggle('is-shifted', cmtOpen);
    }

    reading?.layout();
    host.dataset.lrDetail = dStatus;
    host.dataset.lrToc = s.tocStatus;
    host.dataset.lrTocOpen = s.tocOpen ? '1' : '0';
    host.dataset.lrComments = s.commentsEnabled ? (cError ? 'error' : 'on') : 'off';
    host.dataset.lrCmtPanel = s.listPid ? 'open' : 'closed';
    host.dataset.lrActivePid = s.activePid || '';
  }

  /* ================================================================ */
  /* 文章初始化                                                        */
  /* ================================================================ */

  async function initArticle(article, opts = {}) {
    if (!enabled) return;
    mountUI();
    injectPageStyle();

    if (S) teardownArticle();
    S = createState(article);
    hideNotice();
    hideResumeCard();

    // 重置面板
    if (refs.tocPanel) refs.tocPanel.hidden = true;
    if (refs.cmtPanel) refs.cmtPanel.hidden = true;
    if (refs.tocList) {
      refs.tocList.textContent = '';
      refs.tocList.hidden = true;
    }
    if (refs.tocState) {
      refs.tocState.hidden = true;
      refs.tocState.textContent = '';
    }
    if (refs.others) {
      refs.others.hidden = true;
      refs.others.textContent = '';
      refs.othersBtn.setAttribute('aria-expanded', 'false');
    }
    if (refs.cmtBody) refs.cmtBody.textContent = '';
    if (refs.cmtQuote) {
      refs.cmtQuote.hidden = true;
      refs.cmtQuote.textContent = '';
    }
    if (host) host.dataset.lrArticle = article.key;

    updateToolbar();
    restoreLocal(S);
    reading.restore();
  }

  function teardownArticle() {
    if (!S) return;
    const s = S;
    S.threadCache?.dispose();
    reading?.leave();
    clearTimeout(scrollSaveTimer);
    scrollSaveTimer = null;
    s.detailSeq += 1;
    s.tocSeq += 1;
    s.countsSeq += 1;
    s.listSeq += 1;
    stopReconcile(s);
    clearActiveHighlight(s);
    removeAllBubbles(s);
    S = null;
    if (mounted) {
      if (refs.tocPanel) refs.tocPanel.hidden = true;
      if (refs.cmtPanel) refs.cmtPanel.hidden = true;
      hideNotice();
      hideResumeCard();
      if (host) {
        delete host.dataset.lrActivePid;
        delete host.dataset.lrCmtPanel;
        delete host.dataset.lrAttached;
        delete host.dataset.lrSkipped;
      }
    }
  }

  /* ================================================================ */
  /* 文章详情                                                          */
  /* ================================================================ */

  // Use only local metadata on entry. A normal visit must not query LOFTER.
  async function restoreLocal(s) {
    const store = await storageGet(null);
    if (store['lr.pauseUntil'] > Date.now() && S === s)
      showNotice('访问保护中，插件暂停联网至 ' + new Date(store['lr.pauseUntil']).toLocaleString());
    if (S !== s || !settings.resumeEnabled || s.detailStatus !== 'idle') return;
    const nav = sessionGetJson(SESSION_NAV_FROM_TOC);
    const fromToc = nav?.postId === s.article.postId;
    const rec = fromToc
      ? nav
      : Object.entries(store).find(
          ([k, v]) => k.startsWith(RESUME_PREFIX) && v?.postId === s.article.postId,
        )?.[1];
    if (!/^[1-9]\d{0,19}$/.test(rec?.collectionId)) return;
    s.localResume = {
      collectionId: String(rec.collectionId),
      title: typeof rec.title === 'string' ? rec.title : '',
    };
    s.resumeKey = resumeKey(rec.collectionId);
    if (fromToc) {
      sessionRemove(SESSION_NAV_FROM_TOC);
      s.readingStarted = true;
      scheduleInitialSave(s);
    } else if (!(await maybeRestoreFromTarget(s)) && S === s && !s.readingStarted) await prepareResumeCard(s);
  }

  async function loadDetail(s) {
    s.detailSeq += 1;
    const token = s.detailSeq;
    s.detailStatus = 'loading';
    s.detailError = null;
    updateToolbar();

    try {
      const detail = await send('lr:detail', { authorId: s.article.authorId, postId: s.article.postId });
      if (S !== s || token !== s.detailSeq) return;
      s.detail = detail;
      s.detailStatus = 'ok';
      s.contentIndex = buildContentIndex(detail.content || '');
      updateToolbar();
      await afterDetail(s);
    } catch (err) {
      if (S !== s || token !== s.detailSeq) return;
      s.detailStatus = 'error';
      s.detailError = err;
      showNotice(err.message || '无法读取文章信息');
      s.detail = null;
      updateToolbar();
    }
  }

  async function afterDetail(s) {
    if (S !== s || s.detailStatus !== 'ok' || !s.detail) return;
    const hasCollection = !!s.detail.collectionId;

    if (!hasCollection) return;
    s.resumeKey = resumeKey(s.detail.collectionId);
    const restored = await maybeRestoreFromTarget(s);
    if (S !== s || !enabled) return;
    if (!restored && !s.readingStarted) await prepareResumeCard(s);
    if (S === s && s.readingStarted && !restored) savePositionNow();
  }

  /* ================================================================ */
  /* 目录                                                              */
  /* ================================================================ */

  function chapterUrl(item, s) {
    if (item.pageUrl && isSafePostUrl(item.pageUrl)) return item.pageUrl;
    const sub = isSafeSubdomain(item.blogName)
      ? item.blogName
      : isSafeSubdomain(s.author && s.author.blogName)
        ? s.author.blogName
        : s.article.subdomain;
    let permalink = item.permalink;
    if (!permalink) {
      const bh = toHex(item.blogId);
      const ph = toHex(item.postId);
      permalink = bh && ph ? `${bh}_${ph}` : '';
    }
    if (!permalink || !isSafeSubdomain(sub)) return '';
    return `https://${sub}.lofter.com/post/${permalink}`;
  }

  function isSafePostUrl(url) {
    try {
      const u = new URL(url);
      return (
        u.protocol === 'https:' &&
        /(^|\.)lofter\.com$/i.test(u.hostname) &&
        /^\/post\/[0-9a-f]+_[0-9a-f]+\/?$/i.test(u.pathname)
      );
    } catch (err) {
      return false;
    }
  }

  function isSafeSubdomain(name) {
    return typeof name === 'string' && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(name);
  }

  async function onTocButtonClick() {
    const s = S;
    if (!s) return;
    if (s.detailStatus === 'loading') return;
    if (s.detailStatus !== 'ok') {
      hideNotice();
      await loadDetail(s);
      if (S !== s || !s.detail) return;
      if (!s.detail.collectionId) {
        showNotice('本文未收录在合集中');
        return;
      }
    }
    if (s.tocOpen) closeToc({ returnFocus: true });
    else openToc({ auto: false });
  }

  async function openToc(opts = {}) {
    const s = S;
    if (!s || !s.detail || s.detailStatus !== 'ok' || !s.detail.collectionId) return;
    s.tocOpen = true;
    s.lastPanel = 'toc';
    if (isNarrow() && s.listPid) closeComments({ returnFocus: false });
    if (refs.tocPanel) refs.tocPanel.hidden = false;
    updateToolbar();

    if (s.tocStatus === 'ok') {
      renderToc(s);
      scrollCurrentChapterIntoView(s);
      return;
    }
    if (s.tocStatus === 'loading') {
      renderTocState(s, 'loading');
      return;
    }
    loadToc(s);
  }

  async function loadToc(s) {
    if (!s.detail || !s.detail.collectionId) return;
    s.tocSeq += 1;
    const token = s.tocSeq;
    s.tocStatus = 'loading';
    s.tocError = null;
    updateToolbar();
    renderTocState(s, 'loading');

    try {
      const data = await send('lr:collectionSimple', {
        authorId: s.article.authorId,
        collectionId: s.detail.collectionId,
        postId: s.article.postId,
      });
      if (S !== s || token !== s.tocSeq) return;
      if (!data || !data.collection || String(data.collection.id) !== String(s.detail.collectionId)) {
        throw Object.assign(new Error('合集信息校验未通过'), { code: 'COLLECTION_MISMATCH' });
      }
      s.incomplete = !!data.truncated;
      s.collection = data.collection;
      s.chapters = Array.isArray(data.items) ? data.items : [];
      s.author = data.author || s.author;
      s.currentIndex = typeof data.currentIndex === 'number' ? data.currentIndex : -1;
      if (
        s.currentIndex < 0 ||
        s.chapters.length === 0 ||
        !s.chapters[s.currentIndex] ||
        s.chapters[s.currentIndex].postId !== s.article.postId
      ) {
        throw Object.assign(new Error('接口返回的目录未包含当前文章，暂不显示目录'), {
          code: 'CATALOG_INCOMPLETE',
        });
      }
      s.tocStatus = 'ok';
      updateToolbar();
      renderToc(s);
      scrollCurrentChapterIntoView(s);
    } catch (err) {
      if (S !== s || token !== s.tocSeq) return;
      s.tocStatus = 'error';
      s.tocError = err;
      updateToolbar();
      renderTocState(s, 'error', err);
    }
  }

  function closeToc(opts = {}) {
    const s = S;
    if (!s) return;
    s.tocOpen = false;
    if (refs.tocPanel) refs.tocPanel.hidden = true;
    updateToolbar();
    if (opts.returnFocus && refs.tocBtn && !refs.tocBtn.hidden) refs.tocBtn.focus({ preventScroll: true });
  }

  function renderTocState(s, kind, err) {
    if (!refs.tocState || !refs.tocList) return;
    refs.tocMeta.textContent = '';
    const box = refs.tocState;
    box.textContent = '';
    box.hidden = false;
    refs.tocList.hidden = true;

    if (kind === 'loading') {
      box.append(
        h('span', { class: 'lr-spinner', 'aria-hidden': 'true' }),
        h('span', { text: '正在读取合集目录…' }),
      );
      return;
    }
    if (kind === 'error') {
      const errObj = err || s.tocError || {};
      box.append(
        h('span', { class: 'lr-state-icon', text: '!' }),
        h('span', { class: 'lr-state-title', text: '目录暂时打不开' }),
        h('span', { class: 'lr-state-msg', text: errObj.message || '请稍后重试' }),
        h('button', {
          class: 'lr-btn',
          type: 'button',
          text: '重试',
          onclick: () => {
            if (S === s) loadToc(s);
          },
        }),
      );
    }
  }

  function renderToc(s) {
    if (!refs.tocState || !refs.tocList) return;
    const col = s.collection || {};
    const total = s.chapters.length || col.postCount || 0;
    const idx = s.currentIndex;
    refs.tocState.hidden = true;
    refs.tocList.hidden = false;

    refs.tocName.textContent = col.name || '合集';
    refs.tocName.title = col.description || col.name || '';

    const meta = refs.tocMeta;
    meta.textContent = '';
    if (s.incomplete) {
      meta.append(
        '目录未核全 · 已加载 ' + total + ' 章 ',
        h('button', {
          type: 'button',
          class: 'lr-btn',
          text: '重试',
          onclick: () => {
            if (S === s && s.tocStatus !== 'loading') loadToc(s);
          },
        }),
      );
    } else if (idx >= 0 && total > 0) {
      meta.append('第 ', h('b', { text: String(idx + 1) }), ` / ${total} 章`);
    }
    const nick =
      (s.author && s.author.blogNickName) ||
      (s.detail && s.detail.blogInfo && s.detail.blogInfo.blogNickName) ||
      '';
    if (nick) meta.append(` · ${nick}`);

    const list = refs.tocList;
    list.textContent = '';
    const frag = document.createDocumentFragment();
    s.chapters.forEach((item, i) => {
      const title = item.title || '（无标题）';
      const url = chapterUrl(item, s);
      const a = h(
        'a',
        {
          class: 'lr-toc-item',
          href: url || '#',
          'data-post-id': item.postId,
          title,
        },
        h('span', { class: 'lr-toc-num', text: s.incomplete ? '·' : String(i + 1) }),
        h('span', { class: 'lr-toc-title', text: title }),
      );
      if (i === idx) a.setAttribute('aria-current', 'true');
      a.addEventListener('click', (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        if (S !== s) return;
        if (item.postId === s.article.postId) {
          // 当前章：回到正文开头
          const first = pageParagraphEls()[0];
          if (first) first.scrollIntoView({ block: 'start', behavior: 'smooth' });
          return;
        }
        if (!url) {
          showNotice('这一章的地址不完整，暂时无法跳转', [], { autoHide: 4000 });
          return;
        }
        sessionSetJson(SESSION_NAV_FROM_TOC, {
          postId: item.postId,
          collectionId: s.detail.collectionId,
          title: item.title || '',
        });
        window.location.assign(url);
      });
      frag.append(h('li', { class: 'lr-toc-li' }, a));
    });
    list.append(frag);
  }

  function scrollCurrentChapterIntoView(s) {
    requestAnimationFrame(() => {
      if (S !== s || !refs.tocList || refs.tocList.hidden) return;
      const active = refs.tocList.querySelector('[aria-current="true"]');
      if (!active || !refs.tocBody) return;
      const body = refs.tocBody;
      const top = active.offsetTop - body.clientHeight / 2 + active.offsetHeight / 2;
      body.scrollTop = Math.max(0, top);
    });
  }

  function onOthersToggle() {
    const s = S;
    if (!s) return;
    const o = s.others;
    o.open = !o.open;
    refs.othersBtn.setAttribute('aria-expanded', o.open ? 'true' : 'false');
    if (!o.open) {
      refs.others.hidden = true;
      return;
    }
    refs.others.hidden = false;
    if (o.status === 'ok' || o.status === 'loading') {
      renderOthers(s);
      return;
    }
    loadOthers(s);
  }

  async function loadOthers(s) {
    const o = s.others;
    o.status = 'loading';
    o.error = null;
    renderOthers(s);
    try {
      const data = await send('lr:collectionList', { authorId: s.article.authorId });
      if (S !== s) return;
      o.items = Array.isArray(data.collections) ? data.collections : [];
      o.status = 'ok';
      renderOthers(s);
    } catch (err) {
      if (S !== s) return;
      o.status = 'error';
      o.error = err;
      renderOthers(s);
    }
  }

  function renderOthers(s) {
    if (!refs.others) return;
    const o = s.others;
    const box = refs.others;
    box.textContent = '';
    if (!o.open) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    if (o.status === 'loading') {
      box.append(
        h(
          'div',
          { class: 'lr-other-state' },
          h('span', { class: 'lr-spinner', 'aria-hidden': 'true' }),
          '正在读取…',
        ),
      );
      return;
    }
    if (o.status === 'error') {
      box.append(
        h(
          'div',
          { class: 'lr-other-state' },
          h('span', { text: (o.error && o.error.message) || '读取失败' }),
          h('button', {
            class: 'lr-retry-link',
            type: 'button',
            text: '重试',
            onclick: () => {
              if (S === s) loadOthers(s);
            },
          }),
        ),
      );
      return;
    }
    if (o.status === 'ok') {
      const list = o.items || [];
      if (!list.length) {
        box.append(h('div', { class: 'lr-other-state', text: '作者还没有其他公开合集' }));
        return;
      }
      const currentId = s.detail && s.detail.collectionId;
      for (const col of list) {
        const isCurrent = String(col.id) === String(currentId);
        const countText = col.postCount > 0 ? `${col.postCount} 篇` : '';
        if (isCurrent) {
          box.append(
            h(
              'div',
              { class: 'lr-other-item is-current' },
              h('span', { class: 'lr-other-name', text: col.name || '未命名合集' }),
              h('span', { class: 'lr-other-side', text: countText || '当前' }),
            ),
          );
        } else {
          box.append(
            h(
              'a',
              {
                class: 'lr-other-item',
                href: `https://www.lofter.com/front/blog/collection/share?collectionId=${encodeURIComponent(col.id)}`,
                target: '_blank',
                rel: 'noopener noreferrer',
                title: `${col.name || '合集'}（在新标签页打开原站合集页）`,
              },
              h('span', { class: 'lr-other-name', text: col.name || '未命名合集' }),
              h('span', { class: 'lr-other-side', text: countText || '打开 ↗' }),
            ),
          );
        }
      }
    }
  }

  /* ================================================================ */
  /* 段评：计数与气泡                                                  */
  /* ================================================================ */

  async function onCmtButtonClick() {
    const s = S;
    if (!s || s.countsLoading || s.detailStatus === 'loading') return;
    if (s.detailStatus !== 'ok') {
      await loadDetail(s);
      if (S !== s || s.detailStatus !== 'ok') return;
    }
    if (s.commentsEnabled && s.countsError) {
      // 错误状态点击 = 重试
      hideNotice();
      s.countsError = null;
      loadCountsAndAttach(s);
      return;
    }
    if (s.commentsEnabled) {
      disableComments(s);
      return;
    }
    s.commentsEnabled = true;
    s.countsError = null;
    hideNotice();
    updateToolbar();
    loadCountsAndAttach(s);
  }

  async function loadCountsAndAttach(s) {
    if (!s.commentsEnabled) return;
    s.countsSeq += 1;
    const token = s.countsSeq;
    s.countsLoading = true;
    s.countsError = null;
    updateToolbar();

    try {
      const data = await send('lr:commentCounts', { authorId: s.article.authorId, postId: s.article.postId });
      if (S !== s || token !== s.countsSeq || !s.commentsEnabled) return;
      s.counts = data && data.counts ? data : { counts: {}, total: 0, paragraphs: 0 };
      await waitForParagraphs(12000);
      if (S !== s || token !== s.countsSeq || !s.commentsEnabled) return;
      s.countsLoading = false;
      attachBubbles(s);
      updateToolbar();
      startReconcile(s);

      const attached = s.bubbles.size;
      if (s.counts.total === 0) {
        showNotice('本文暂无段评', [], { autoHide: 3600 });
      } else if (attached === 0) {
        showNotice('正文段落尚未加载完成或已变动，未能标出段评', [
          {
            label: '重试',
            onClick: () => {
              if (S === s && s.commentsEnabled) {
                hideNotice();
                loadCountsAndAttach(s);
              }
            },
          },
        ]);
      } else if (s.skipped.length) {
        try {
          console.info(
            `[LOFTER 阅读增强] ${attached} 个段落已标注，${s.skipped.length} 个因缺失/重复/正文变化被跳过`,
          );
        } catch (err) {
          /* noop */
        }
      }
    } catch (err) {
      if (S !== s || token !== s.countsSeq) return;
      s.countsLoading = false;
      s.countsError = err;
      s.counts = null;
      updateToolbar();
      showNotice(`段评加载失败：${err.message || '请稍后重试'}`, [
        {
          label: '重试',
          onClick: () => {
            if (S === s && s.commentsEnabled) {
              hideNotice();
              s.countsError = null;
              loadCountsAndAttach(s);
            }
          },
        },
      ]);
    }
  }

  function disableComments(s) {
    if (!s) return;
    s.commentsEnabled = false;
    s.countsSeq += 1;
    s.countsLoading = false;
    s.countsError = null;
    s.counts = null;
    stopReconcile(s);
    closeComments({ returnFocus: false });
    clearActiveHighlight(s);
    removeAllBubbles(s);
    hideNotice();
    if (host) {
      delete host.dataset.lrAttached;
      delete host.dataset.lrSkipped;
    }
    updateToolbar();
  }

  function startReconcile(s) {
    stopReconcile(s);
    // 只在正文内容或段落身份改变时重新核对，避免空闲时轮询或监视自己的气泡。
    const selector = '[id^="p_"]';
    const observer = new MutationObserver((records) => {
      const affected = records.some(
        (r) =>
          r.target.parentElement?.closest(selector) ||
          r.target.closest?.(selector) ||
          (r.type === 'attributes' && PID_RE.test(r.oldValue || '')) ||
          [...r.addedNodes, ...r.removedNodes].some(
            (n) => n.matches?.(selector) || n.querySelector?.(selector),
          ),
      );
      if (!affected) return;
      clearTimeout(s.reconcileTimer);
      s.reconcileTimer = setTimeout(() => {
        if (S !== s || !s.commentsEnabled || !s.counts) return;
        observer.disconnect();
        const focused = document.activeElement?.dataset?.lrPid;
        clearActiveHighlight(s);
        attachBubbles(s);
        if (focused) s.bubbles.get(focused)?.focus({ preventScroll: true });
        observe();
      }, 100);
    });
    const observe = () =>
      observer.observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
        attributeFilter: ['id'],
        attributeOldValue: true,
      });
    s.observer = observer;
    observe();
  }

  function stopReconcile(s) {
    s.observer?.disconnect();
    s.observer = null;
    clearTimeout(s.reconcileTimer);
    s.reconcileTimer = null;
  }

  /* ================================================================ */
  /* 段评：右侧面板                                                    */
  /* ================================================================ */

  function onBubbleClick(s, pid) {
    if (s.listPid === pid && refs.cmtPanel && !refs.cmtPanel.hidden) {
      closeComments({ returnFocus: true });
      return;
    }
    selectParagraph(s, pid);
  }

  function selectParagraph(s, pid) {
    const el = s.paraEls.get(pid);
    if (!el || !el.isConnected) return;

    if (s.activePid && s.activePid !== pid) clearActiveHighlight(s);
    s.activePid = pid;
    el.classList.add('lr-para-active');
    for (const [p, b] of s.bubbles) b.setAttribute('aria-pressed', p === pid ? 'true' : 'false');
    s.lastBubble = s.bubbles.get(pid) || s.lastBubble;

    // 窄窗口一次只开一个侧栏
    if (isNarrow() && s.tocOpen) closeToc({ returnFocus: false });
    s.lastPanel = 'comments';

    s.listSeq += 1;
    const seq = s.listSeq;
    s.listPid = pid;
    s.listStatus = 'loading';
    s.listError = null;
    s.listPartialError = null;
    s.listItems = [];
    s.listOffset = 0;
    s.hasMore = false;
    s.listExpected = (s.counts && s.counts.counts && s.counts.counts[pid]) || 0;
    s.listQuote = paragraphQuote(s, pid, el);

    if (refs.cmtPanel) refs.cmtPanel.hidden = false;
    if (refs.cmtQuote) {
      refs.cmtQuote.textContent = s.listQuote;
      refs.cmtQuote.hidden = !s.listQuote;
    }
    renderCommentsHeader(s);
    renderCommentsBody(s);
    updateToolbar();
    reading?.position(el);
    loadCommentsList(s, pid, seq);
  }

  async function loadCommentsList(s, pid, seq) {
    if (s.paging === seq) return;
    s.paging = seq;
    const all = s.listItems;
    const seen = new Set(all.map((c) => c.id));
    try {
      const page = await send('lr:commentList', {
        authorId: s.article.authorId,
        postId: s.article.postId,
        pid,
        offset: s.listOffset,
      });
      if (S !== s || seq !== s.listSeq) return;
      const before = all.length;
      for (const item of page.items) {
        if (!item.id || seen.has(item.id)) continue;
        seen.add(item.id);
        all.push(item);
      }
      s.listOffset += page.rawCount;
      s.hasMore = all.length > before && all.length < s.listExpected && s.listOffset <= 5000;
      s.listStatus = 'ok';
      s.listPartialError = null;
    } catch (err) {
      if (S !== s || seq !== s.listSeq) return;
      if (all.length) {
        s.listPartialError = err;
        s.hasMore = true;
      } else {
        s.listError = err;
        s.listStatus = 'error';
      }
    } finally {
      if (s.paging === seq) s.paging = null;
    }
    if (S !== s || seq !== s.listSeq) return;
    renderCommentsHeader(s);
    renderCommentsBody(s);
  }

  function closeComments(opts = {}) {
    const s = S;
    if (!s) return;
    s.listSeq += 1;
    s.listPid = null;
    s.listStatus = 'idle';
    s.listError = null;
    s.listItems = [];
    s.listPartialError = null;
    s.listQuote = '';
    if (refs.cmtPanel) refs.cmtPanel.hidden = true;
    clearActiveHighlight(s);
    s.activePid = null;
    const bubble = s.lastBubble;
    s.lastBubble = null;
    updateToolbar();
    if (opts.returnFocus) {
      if (bubble && bubble.isConnected) bubble.focus({ preventScroll: true });
      else if (refs.cmtBtn && !refs.cmtBtn.hidden) refs.cmtBtn.focus({ preventScroll: true });
    }
  }

  function renderCommentsHeader(s) {
    if (!refs.cmtTitle) return;
    if (s.listStatus === 'loading') {
      refs.cmtTitle.textContent = s.listExpected > 0 ? `正在加载 ${s.listExpected} 条评论…` : '正在加载评论…';
    } else if (s.listStatus === 'error') {
      refs.cmtTitle.textContent = '评论加载失败';
    } else if (s.listStatus === 'ok') {
      const n = Math.max(s.listItems.length, s.listExpected);
      refs.cmtTitle.textContent = `${n} 条评论`;
    } else {
      refs.cmtTitle.textContent = '段落评论';
    }
  }

  function makeStateBlock({ icon, title, msg, action }) {
    const box = h('div', { class: 'lr-state' });
    if (icon) box.append(icon);
    if (title) box.append(h('span', { class: 'lr-state-title', text: title }));
    if (msg) box.append(h('span', { class: 'lr-state-msg', text: msg }));
    if (action) {
      box.append(
        h('button', {
          class: 'lr-btn',
          type: 'button',
          text: action.label,
          onclick: action.onClick,
        }),
      );
    }
    return box;
  }

  function renderCommentsBody(s) {
    const body = refs.cmtBody;
    if (!body) return;
    body.textContent = '';
    const pid = s.listPid;
    if (!pid) return;

    if (s.listStatus === 'loading') {
      body.append(
        makeStateBlock({
          icon: h('span', { class: 'lr-spinner', 'aria-hidden': 'true' }),
          title: '正在读取这一段评论…',
        }),
      );
      return;
    }

    if (s.listStatus === 'error') {
      body.append(
        makeStateBlock({
          icon: h('span', { class: 'lr-state-icon', text: '!' }),
          title: '评论加载失败',
          msg: (s.listError && s.listError.message) || '请稍后重试',
          action: {
            label: '重试',
            onClick: () => retryComments(s, pid),
          },
        }),
      );
      return;
    }

    if (s.listStatus === 'ok') {
      if (s.listItems.length === 0) {
        body.append(
          makeStateBlock({
            icon: h('span', { class: 'lr-state-icon', text: '○' }),
            title: '这一段还没有评论',
            msg: '换一段看看，或者稍后再来。',
          }),
        );
        return;
      }
      for (const c of s.listItems) body.append(renderComment(c));
      if (s.hasMore) {
        const more = h('button', {
          class: 'lr-retry-link',
          type: 'button',
          text: s.listPartialError ? '重试本页' : '加载更多',
          onclick: async () => {
            if (S !== s || s.listPid !== pid) return;
            more.disabled = true;
            await loadCommentsList(s, pid, s.listSeq);
          },
        });
        body.append(
          h(
            'div',
            { class: 'lr-cmt-footnote' },
            h('span', { text: s.listPartialError?.message || '已加载 ' + s.listItems.length + ' 条' }),
            more,
          ),
        );
      }
    }
  }

  function retryComments(s, pid) {
    if (S !== s || s.listPid !== pid) return;
    s.listSeq += 1;
    const seq = s.listSeq;
    s.listStatus = 'loading';
    s.listError = null;
    s.listPartialError = null;
    s.listItems = [];
    s.listOffset = 0;
    s.hasMore = false;
    s.listExpected = (s.counts && s.counts.counts && s.counts.counts[pid]) || s.listExpected || 0;
    renderCommentsHeader(s);
    renderCommentsBody(s);
    loadCommentsList(s, pid, seq);
  }

  async function publishReply(s, c, root, text) {
    const { postId, authorId } = s.article;
    const article = { postId, authorId };
    let frame;
    try {
      let token = await send('lr:probe', { article });
      if (!token) {
        // Some themes lazy-load the native comment section only at the footer.
        await send('lr:slot');
        frame = h('iframe', {
          hidden: true,
          src: 'https://www.lofter.com/comment.do?pid=' + postId + '&bid=' + authorId,
        });
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 8000);
          frame.onload = () => {
            clearTimeout(timer);
            resolve();
          };
          shadow.append(frame);
        });
        token = await send('lr:probe', { article });
      }
      if (!token) return { error: '未连接到原站评论框，请登录 LOFTER 并打开文末评论后重试。' };
      if (S !== s || parseArticleUrl(location.href)?.key !== s.article.key)
        return { error: '文章已切换，未发送。' };
      const target = { id: String(c.id), authorId: String(c.authorId), root: String(root.id) };
      return await LR_REPLIES.verifiedSend(postId, target, text, async () => {
        if (S !== s || parseArticleUrl(location.href)?.key !== s.article.key)
          return { error: '文章已切换，未发送。' };
        return send('lr:publish', { article, target, text, token });
      });
    } finally {
      frame?.remove();
    }
  }

  function attachComposer(article, foot, c, root = c, card = article) {
    const s = S,
      pid = s.listPid;
    if (!/^[1-9]\d*$/.test(c.authorId) || !/^[1-9]\d*$/.test(c.id)) return;
    s.drafts ??= new Map();
    s.uncertain ??= new Set();
    const open = h('button', {
      class: 'lr-preview lr-compose-open',
      type: 'button',
      text: '回复',
      'aria-expanded': 'false',
    });
    foot.append(open);
    const input = h('textarea', {
      maxlength: 400,
      rows: 3,
      placeholder: '回复 ' + c.author,
      'aria-label': '回复 ' + c.author,
    });
    const status = h('span', { role: 'status' });
    const cancel = h('button', { type: 'button', class: 'lr-preview', text: '收起' });
    const submit = h('button', { type: 'button', class: 'lr-send', text: '发布回复' });
    const panel = h(
      'div',
      { class: 'lr-compose', hidden: true },
      input,
      h('div', { class: 'lr-c-foot' }, status, cancel, submit),
    );
    if (article === foot) article.append(panel);
    else foot.after(panel);
    function update() {
      status.textContent = s.uncertain.has(c.id)
        ? '未确认发布结果，请先刷新核对，避免重复发送。'
        : input.value.length + ' / 400';
      submit.disabled =
        s.uncertain.has(c.id) || !input.value.trim() || input.value.length > 400 || s.sending === c.id;
    }
    function toggle() {
      panel.hidden = !panel.hidden;
      open.setAttribute('aria-expanded', String(!panel.hidden));
      if (panel.hidden) {
        open.focus();
        return;
      }
      input.value = s.drafts.get(c.id) || '';
      update();
      input.focus();
    }
    open.addEventListener('click', toggle);
    cancel.addEventListener('click', toggle);
    input.addEventListener('input', () => {
      s.drafts.set(c.id, input.value);
      update();
    });
    submit.addEventListener('click', async (e) => {
      const text = input.value.trim();
      if (!e.isTrusted || !text || text.length > 400 || submit.disabled) return;
      if (s.sending) {
        status.textContent = '上一条还在发送，请稍候';
        return;
      }
      if (
        S !== s ||
        s.listPid !== pid ||
        !article.isConnected ||
        parseArticleUrl(location.href)?.key !== s.article.key
      )
        return;
      if (
        !window.confirm(
          '使用当前 LOFTER 账号公开回复 ' +
            c.author +
            '？\n原评论：' +
            c.content.slice(0, 80) +
            '\n\n' +
            text,
        )
      )
        return;
      s.sending = c.id;
      input.disabled = submit.disabled = cancel.disabled = open.disabled = true;
      status.textContent = '正在发送…';
      let result;
      try {
        result = await publishReply(s, c, root, text);
      } catch (err) {
        if (['RATE_LIMIT', 'BUSY'].includes(err.code)) result = { error: err.message };
        /* Delivery may have succeeded. Never retry automatically. */
      }
      s.sending = null;
      if (S !== s) return;
      if (result?.id) {
        s.drafts.delete(c.id);
        s.threadCache?.dispose();
        s.threadCache = null;

        if (s.listPid === pid && article.isConnected) {
          root.replyCount = Math.max(root.replyCount, root.replies.length) + 1;
          root.replies.push({ id: result.id, author: '我', content: text, to: c === root ? '' : c.author });
          const fresh = renderComment(root);
          card.replaceWith(fresh);
          fresh.append(h('div', { role: 'status', class: 'lr-c-foot', text: '回复已发布' }));
          // Do not launch another page scan after a successful write.
        }
        return;
      }
      input.disabled = cancel.disabled = open.disabled = false;
      if (!result?.error) s.uncertain.add(c.id);
      submit.disabled = !result?.error;
      status.textContent = result?.error || '未确认发布结果，请先刷新核对，避免重复发送。';
    });
  }

  function renderComment(c) {
    const name = c.author || 'LOFTER 用户';
    const head = h(
      'div',
      { class: 'lr-cmt-head' },
      h('span', { class: 'lr-avatar', 'aria-hidden': 'true', text: initialOf(name) }),
      h('span', { class: 'lr-c-author', text: name, title: name }),
      c.isAuthor ? h('span', { class: 'lr-tag-author', text: '作者' }) : null,
      h('time', { class: 'lr-c-time', text: formatTime(c.publishTime) }),
    );
    head.querySelector('.lr-avatar').style.background = avatarColor(name);

    const article = h(
      'article',
      { class: 'lr-comment', role: 'listitem' },
      head,
      h('p', { class: 'lr-c-text', text: c.content || '' }),
    );

    const foot = h('div', { class: 'lr-c-foot' });
    if (c.likeCount > 0) foot.append(h('span', { class: 'lr-c-like', text: c.likeCount + ' 赞' }));
    if (c.ipLocation) foot.append(h('span', { text: c.ipLocation }));
    const total = Math.max(c.replyCount, c.replies.length);
    if (total) {
      const s = S,
        pid = s.listPid;
      const box = h('div', { class: 'lr-replies', hidden: true, 'aria-live': 'polite' });
      const button = h('button', {
        type: 'button',
        class: 'lr-preview',
        'aria-expanded': 'false',
        text: total + ' 条回复 ›',
      });
      foot.append(button);
      article.append(foot, box);
      button.addEventListener('click', async () => {
        box.hidden = !box.hidden;
        button.setAttribute('aria-expanded', String(!box.hidden));
        button.textContent = box.hidden ? total + ' 条回复 ›' : '收起回复';
        if (box.hidden || box.dataset.done || box.dataset.loading) return;
        box.dataset.loading = '1';
        box.textContent = '正在查找回复…';
        s.threadCache ??= LR_REPLIES.create(s.article);
        let replies;
        try {
          replies = c.replies.length >= total ? [] : await s.threadCache.get(c.id, pid, total);
        } catch (err) {
          delete box.dataset.loading;
          box.textContent = err.message || '读取失败，请稍后重试';
          return;
        }
        if (S !== s || s.listPid !== pid || !article.isConnected) return;
        const found = new Map(replies.map((r) => [String(r.id), r]));
        const merge = (items) => {
          for (const r of items) if (!found.has(String(r.id))) found.set(String(r.id), r);
        };
        merge(c.replies);
        if (S !== s || s.listPid !== pid || !article.isConnected) return;
        delete box.dataset.loading;
        box.replaceChildren();
        for (const r of found.values()) {
          const row = h(
            'div',
            { class: 'lr-reply' },
            h('b', { text: r.author }),
            r.to ? h('span', { class: 'lr-target', text: ' 回复 ' + r.to }) : '',
            '：',
            r.content,
          );
          box.append(row);
          attachComposer(row, row, r, c, article);
        }
        if (found.size < total && s.threadCache.exhausted) {
          box.append(
            h('span', {
              class: 'lr-target',
              text: '已显示 ' + found.size + ' / ' + total + ' 条，其余回复暂不可见',
            }),
          );
        }
        if (found.size >= total || s.threadCache.exhausted) box.dataset.done = '1';
        else {
          box.append(
            h('button', {
              type: 'button',
              class: 'lr-preview',
              text: '已显示 ' + found.size + ' / ' + total + ' 条，点击继续查找',
              onclick: () => {
                box.hidden = true;
                button.click();
              },
            }),
          );
        }
      });
    } else article.append(foot);
    attachComposer(article, foot, c);
    return article;
  }

  /* ================================================================ */
  /* 断点续读                                                          */
  /* ================================================================ */

  // 只用正文区域的用户输入确认阅读，排除侧栏滚动、页面布局和浏览器自动定位。
  function markReadingIntent(e) {
    if (!S || !e.isTrusted || !settings.resumeEnabled || e.composedPath().includes(host)) return;
    if (
      e.type === 'keydown' &&
      (isEditableTarget(e.target) ||
        !['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(e.key))
    )
      return;
    if (e.type === 'pointerdown' && e.clientX < document.documentElement.clientWidth) return;
    S.intentUntil = Date.now() + 1000;
  }

  function onScroll() {
    if (!S || !enabled || !settings.resumeEnabled) return;
    if (Date.now() < S.suppressSaveUntil) return;
    if (!S.readingStarted) {
      if (Date.now() > S.intentUntil || !topVisiblePid()) return;
      S.readingStarted = true;
      S.resumeSeq++;
      S.resumeRecord = null;
      hideResumeCard();
    }
    if (scrollSaveTimer) return;
    scrollSaveTimer = setTimeout(() => {
      scrollSaveTimer = null;
      savePositionNow(false);
    }, 650);
  }

  function onVisibilityChange() {
    if (document.visibilityState === 'hidden') savePositionNow(false);
  }

  function onPageLeave() {
    savePositionNow(false);
  }

  function onPageShow(e) {
    if (e.persisted) checkUrlChange();
  }

  function scheduleInitialSave(s) {
    setTimeout(() => {
      if (S !== s || !enabled) return;
      savePositionNow(false);
    }, 1300);
  }

  function savePositionNow(force = false) {
    const s = S;
    const info = s?.detail || s?.localResume;
    if (!s || !enabled || !info?.collectionId) return;
    if (!settings.resumeEnabled || !s.readingStarted || s.resumeRecord) return;
    if (!force && Date.now() < s.suppressSaveUntil) return;
    if (!document.documentElement) return;

    const pid = topVisiblePid();
    if (!pid) return;
    const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    const ratio = Math.round(Math.min(1, Math.max(0, window.scrollY / max)) * 10000) / 10000;
    const sig = `${s.article.postId}|${pid}`;
    if (!force && sig === s.lastSavedSig) return;
    s.lastSavedSig = sig;

    const rec = {
      v: 1,
      collectionId: (s.detail || s.localResume).collectionId,
      postId: s.article.postId,
      url: `${location.origin}${location.pathname}`,
      title: info.title || '',
      pid: pid || '',
      ratio,
      updatedAt: Date.now(),
    };
    storageSet({ [resumeKey((s.detail || s.localResume).collectionId)]: rec });
  }

  async function prepareResumeCard(s) {
    if (!settings.resumeEnabled) {
      hideResumeCard();
      return;
    }
    const colId = (s.detail || s.localResume).collectionId;
    const key = resumeKey(colId);
    s.resumeKey = key;
    const seq = ++s.resumeSeq;
    const stale = () => S !== s || !enabled || !settings.resumeEnabled || s.resumeSeq !== seq;
    const store = await storageGet(key);
    if (stale()) return;
    const rec = store[key];
    if (!rec || typeof rec !== 'object' || String(rec.collectionId) !== String(colId)) {
      hideResumeCard();
      return;
    }

    if (String(rec.postId) === s.article.postId) {
      if (!rec.pid) {
        hideResumeCard();
        return;
      }
      await waitForParagraphs(5000);
      if (stale()) return;
      if (topVisiblePid() === rec.pid) {
        hideResumeCard();
        return;
      }
      s.resumeRecord = rec;
      showResumeCard('回到上次位置', '上次读到的那一段');
      return;
    }

    if (!parseArticleUrl(rec.url)) {
      // 地址不完整则尝试用当前子域与记录重建
      if (rec.postId && rec.blogId) {
        const perm = `${toHex(rec.blogId)}_${toHex(rec.postId)}`;
        rec.url = `https://${s.article.subdomain}.lofter.com/post/${perm}`;
      }
    }
    s.resumeRecord = rec;
    const title = rec.title || '上一篇文章';
    showResumeCard('继续阅读', title);
  }

  async function maybeRestoreFromTarget(s) {
    const target = sessionGetJson(SESSION_RESUME_TARGET);
    if (!settings.resumeEnabled || !target || typeof target !== 'object') return false;
    const colId = (s.detail || s.localResume).collectionId;
    if (String(target.postId) !== s.article.postId || String(target.collectionId) !== String(colId))
      return false;
    sessionRemove(SESSION_RESUME_TARGET);
    s.suppressSaveUntil = Date.now() + 5000;
    await waitForParagraphs(6000);
    if (S !== s || !settings.resumeEnabled) return true;
    let done = false;
    if (target.pid) {
      const el = findPageParaEl(target.pid);
      if (el) {
        el.scrollIntoView({ block: 'center' });
        flashPara(el);
        done = true;
      }
    }
    if (!done && target.ratio) {
      const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      window.scrollTo(0, Math.round(Number(target.ratio) * max));
    }
    s.suppressSaveUntil = 0;
    s.readingStarted = done || !!target.ratio;
    return true;
  }

  function onResumeMainClick() {
    const s = S;
    const rec = s && s.resumeRecord;
    if (!rec) return;
    if (String(rec.postId) === s.article.postId) {
      s.resumeRecord = null;
      s.readingStarted = true;
      hideResumeCard();
      if (rec.pid && scrollToPid(rec.pid)) {
        s.lastSavedSig = '';
      } else if (rec.ratio) {
        const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
        window.scrollTo(0, Math.round(Number(rec.ratio) * max));
      }
      return;
    }
    const url = parseArticleUrl(rec.url) ? rec.url : '';
    if (!url) {
      hideResumeCard();
      showNotice('这条阅读记录的地址无法识别，已忽略', [], { autoHide: 4000 });
      return;
    }
    sessionSetJson(SESSION_RESUME_TARGET, {
      collectionId: rec.collectionId,
      postId: rec.postId,
      pid: rec.pid || '',
      ratio: rec.ratio || 0,
    });
    window.location.assign(url);
  }

  function onResumeClearClick() {
    const s = S;
    if (!s || !s.resumeKey) return;
    s.readingStarted = false;
    s.intentUntil = 0;
    s.resumeSeq++;
    const key = s.resumeKey;
    s.resumeRecord = null;
    hideResumeCard();
    storageRemove(key);
  }

  function scrollToPid(pid) {
    const el = findPageParaEl(pid);
    if (!el) return false;
    el.scrollIntoView({ block: 'center' });
    flashPara(el);
    return true;
  }

  function flashPara(el) {
    el.classList.remove('lr-para-flash');
    // 强制重排以便重复触发动画
    void el.offsetWidth;
    el.classList.add('lr-para-flash');
    setTimeout(() => {
      el.classList.remove('lr-para-flash');
    }, 1800);
  }

  /* ================================================================ */
  /* 键盘、窄屏、URL 变化                                              */
  /* ================================================================ */

  function isEditableTarget(t) {
    if (!t || !(t instanceof Element)) return false;
    const tag = t.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (t.isContentEditable) return true;
    return false;
  }

  function onKeyDown(e) {
    if (e.key !== 'Escape' || e.isComposing) return;
    if (reading?.dismiss()) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    const s = S;
    if (!s) return;
    if (isEditableTarget(e.target)) return;

    const cmtOpen = refs.cmtPanel && !refs.cmtPanel.hidden;
    if (cmtOpen) {
      e.preventDefault();
      e.stopPropagation();
      closeComments({ returnFocus: true });
      return;
    }
    if (s.tocOpen) {
      e.preventDefault();
      e.stopPropagation();
      closeToc({ returnFocus: true });
    }
  }

  function onWindowResize() {
    const s = S;
    if (!s || !isNarrow()) return;
    const tocOpen = s.tocOpen;
    const cmtOpen = !!(refs.cmtPanel && !refs.cmtPanel.hidden && s.listPid);
    if (tocOpen && cmtOpen) {
      if (s.lastPanel === 'comments') closeToc({ returnFocus: false });
      else closeComments({ returnFocus: false });
    }
  }

  function checkUrlChange() {
    if (location.href === lastHref) return;
    lastHref = location.href;
    const article = parseArticleUrl(location.href);
    if (!article) {
      teardownArticle();
      if (mounted) {
        updateToolbar();
        if (refs.wrap) refs.wrap.hidden = true;
      }
      return;
    }
    if (!enabled) {
      S = null;
      return;
    }
    if (S && S.article.key === article.key) return;
    if (mounted && refs.wrap) refs.wrap.hidden = false;
    initArticle(article, { source: 'urlchange' });
  }

  /* ================================================================ */
  /* 启用 / 退出增强模式                                               */
  /* ================================================================ */

  function enableEnhancement() {
    sessionRemove(SESSION_DISABLED);
    if (enabled) return true;
    const article = parseArticleUrl(location.href);
    if (!article) return false;
    enabled = true;
    lastHref = location.href;
    if (!urlWatchTimer) urlWatchTimer = setInterval(checkUrlChange, 600);
    initArticle(article, { source: 'enable' });
    return true;
  }

  function disableEnhancement() {
    enabled = false;
    sessionSet(SESSION_DISABLED, '1');
    teardownArticle();
    unmountUI();
  }

  /* ================================================================ */
  /* 存储与消息                                                        */
  /* ================================================================ */

  async function loadSettings() {
    const store = await storageGet(SETTINGS_KEY);
    const v = store[SETTINGS_KEY];
    settings = { resumeEnabled: !(v && v.resumeEnabled === false) };
  }

  function onStorageChanged(changes, area) {
    if (area !== 'local') return;
    const until = changes['lr.pauseUntil']?.newValue;
    if (mounted && until > Date.now())
      showNotice('检测到访问限制，插件暂停联网至 ' + new Date(until).toLocaleString());
    if (changes[SETTINGS_KEY]) {
      const v = changes[SETTINGS_KEY].newValue;
      settings = { resumeEnabled: !(v && v.resumeEnabled === false) };
      if (!settings.resumeEnabled) {
        if (S) {
          S.resumeSeq++;
          S.resumeRecord = null;
          S.readingStarted = false;
        }
        hideResumeCard();
      } else if (
        S &&
        enabled &&
        S.detailStatus === 'ok' &&
        S.detail &&
        S.detail.collectionId &&
        !(refs.tocPanel && !refs.tocPanel.hidden)
      ) {
        prepareResumeCard(S);
      }
      return;
    }
    if (S && S.resumeKey && changes[S.resumeKey]) {
      const next = changes[S.resumeKey].newValue;
      if (!next) {
        // 记录被清除（例如弹窗里点了清除）
        const wasShowing = refs.resume && !refs.resume.hidden;
        S.resumeSeq++;
        S.lastSavedSig = '';
        S.readingStarted = false;
        S.intentUntil = 0;
        S.resumeRecord = null;
        if (wasShowing) hideResumeCard();
      }
    }
  }

  function statusPayload() {
    const s = S;
    const article = parseArticleUrl(location.href);
    if (!s) {
      return {
        supported: !!article,
        enabled,
        article: article ? { authorId: article.authorId, postId: article.postId } : null,
        title: '',
        detailStatus: 'idle',
        hasCollection: false,
        tocOpen: false,
        commentsEnabled: false,
        countsError: false,
        resumeEnabled: settings.resumeEnabled,
      };
    }
    return {
      supported: true,
      enabled,
      article: { authorId: s.article.authorId, postId: s.article.postId },
      title: s.detail ? s.detail.title : '',
      detailStatus: s.detailStatus,
      hasCollection: !!(s.detail && s.detail.collectionId),
      tocOpen: s.tocOpen,
      commentsEnabled: s.commentsEnabled,
      countsError: !!s.countsError,
      resumeEnabled: settings.resumeEnabled,
    };
  }

  function onRuntimeMessage(msg, sender, sendResponse) {
    if (!msg || typeof msg.type !== 'string') return undefined;
    if (sender && sender.id && sender.id !== chrome.runtime.id) return undefined;

    if (msg.type === 'lr:getStatus') {
      sendResponse({ ok: true, data: statusPayload() });
      return undefined;
    }
    if (msg.type === 'lr:setEnabled') {
      let ok = true;
      if (msg.enabled === false) disableEnhancement();
      else {
        loadSettings().then(() => {
          ok = enableEnhancement();
          sendResponse({ ok, data: statusPayload() });
        });
        return true;
      }
      sendResponse({ ok, data: statusPayload() });
      return undefined;
    }
    return undefined;
  }

  /* ================================================================ */
  /* 启动                                                              */
  /* ================================================================ */

  async function boot() {
    chrome.runtime.onMessage.addListener(onRuntimeMessage);
    chrome.storage.onChanged.addListener(onStorageChanged);
    await loadSettings();

    const article = parseArticleUrl(location.href);
    if (!article) return;
    if (sessionGet(SESSION_DISABLED) === '1') return;

    enabled = true;
    initArticle(article, { source: 'load' });

    urlWatchTimer = setInterval(checkUrlChange, 600);
  }

  boot();
})();
