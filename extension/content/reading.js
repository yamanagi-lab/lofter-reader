'use strict';

// Only reflow the visible article. Never substitute content from the API.
const LR_READING = (() => {
  const key = 'lr.typography.v1';
  const defaults = { size: 19, leading: 1.9, width: 680, face: 'sans', theme: 'white' };
  const themes = { paper: ['#faf6ed', '#342f28'], white: ['#fff', '#303234'], night: ['#202224', '#e3dfd5'] };
  const fonts = { serif: '"Songti SC","STSong",serif', sans: '"PingFang SC","Microsoft YaHei",sans-serif' };
  const css = `
    html[data-lr-book], html[data-lr-book] body, html[data-lr-book] body [data-lr-path] {
      display:block!important;float:none!important;position:static!important;transform:none!important;
      width:auto!important;min-width:0!important;max-width:none!important;height:auto!important;
      min-height:0!important;max-height:none!important;margin:0!important;padding:0!important;
      overflow:visible!important;border:0!important;background:var(--lr-paper)!important;
      box-sizing:border-box!important;columns:auto!important;
    }
    html[data-lr-book] body {min-height:100vh!important;overflow-wrap:anywhere!important}
    html[data-lr-book] :is(body,[data-lr-path]) > :not([data-lr-path],[data-lr-text],#lofter-reader-host) {display:none!important}
    html[data-lr-book] :is(body,[data-lr-path])::before,html[data-lr-book] :is(body,[data-lr-path])::after {display:none!important}
    html[data-lr-book] body [data-lr-text] {
      display:block!important;position:static!important;float:none!important;box-sizing:border-box!important;
      min-width:0!important;max-width:none!important;width:min(var(--lr-measure),100% - 40px)!important;
      height:auto!important;max-height:none!important;margin:auto!important;padding:54px 0 110px!important;
      background:none!important;border:none!important;overflow:visible!important;
      font:var(--lr-size)/var(--lr-leading) var(--lr-face)!important;color:var(--lr-color)!important;
      text-align:left!important;overflow-wrap:anywhere!important;white-space:normal!important;
    }
    html[data-lr-book] [data-lr-text] :is(p,div,span,font,li,blockquote,a,strong,em,b,i) {
      font-family:inherit!important;font-size:inherit!important;line-height:inherit!important;color:inherit!important;
      max-width:100%!important;min-width:0!important;box-sizing:border-box!important;white-space:normal!important;
    }
    html[data-lr-book] [data-lr-text] p {margin:0 0 .85em!important;width:auto!important}
    html[data-lr-book] [data-lr-text] p[data-lr-space] {margin:0!important;line-height:1.2!important}
    html[data-lr-book] [data-lr-space]:not(:has(.lr-pbubble)) {height:1px!important;overflow:hidden!important}
    html[data-lr-book] [data-lr-text] :is(img,video,iframe,pre,table){max-width:100%!important;overflow:auto}
    html[data-lr-book] [data-lr-text] img {height:auto!important}
    html[data-lr-book] [data-lr-text]::before {
      content:attr(data-lr-text)!important;display:block!important;font-size:1.48em!important;
      line-height:1.45!important;font-weight:650!important;letter-spacing:.02em!important;
      border:0!important;padding:0!important;margin:0 0 1.2em!important;
    }
    @media(min-width:1100px){
      html[data-lr-book] body [data-lr-text] {
        --lr-space:calc(100% - 40px - var(--lr-left,0px) - var(--lr-right,0px));
        width:min(var(--lr-measure),var(--lr-space))!important;
        position:relative!important;
        --lr-gutter:calc((100% - min(var(--lr-measure),var(--lr-space))) / 2 - 20px);
        left:calc(max(0px,var(--lr-left,0px) - var(--lr-gutter)) - max(0px,var(--lr-right,0px) - var(--lr-gutter)))!important;
        transition:left .28s cubic-bezier(.22,1,.36,1);
      }
    }
    @media(prefers-reduced-motion:reduce){
      html[data-lr-book] body [data-lr-text] {transition:none!important}
    }
    @media(max-width:1099px){
      html[data-lr-book][data-lr-sheet] body [data-lr-text]{padding-bottom:62vh!important}
      html[data-lr-book] body [data-lr-text]{padding-top:24px!important}
    }
  `;
  const skin = `
    .lr-settings {position:fixed;bottom:76px;right:16px;width:min(300px,100vw - 28px);padding:20px;
      color:var(--lr-ink);background:var(--lr-panel);border:1px solid var(--lr-line);border-radius:16px;
      box-shadow:0 10px 40px #221c1626;pointer-events:auto;max-height:calc(100dvh - 96px);overflow:auto;z-index:5}
    .lr-settings label,.lr-settings header {display:flex;align-items:center;justify-content:space-between;gap:8px}
    .lr-settings label {margin-top:16px;font-size:13px}
    .lr-settings input {accent-color:var(--lr-accent);width:45%;min-width:0}
    .lr-settings output {min-width:44px;text-align:right;font-variant-numeric:tabular-nums}
    .lr-settings select {font:inherit;border:1px solid var(--lr-line);background:var(--lr-panel);color:inherit;padding:4px 8px;border-radius:7px}
    .lr-settings button {font-size:13px;color:var(--lr-accent-strong)}
    :host([data-book=night]) {--lr-panel:#292d31;--lr-panel-2:#1d2124;--lr-ink:#edf0ef;--lr-ink-2:#d3d9d9;--lr-muted:#aab5b6;--lr-line:#40474a;--lr-accent:#5edccd;--lr-accent-strong:#83e6da;--lr-accent-soft:#193f3b}
    :host([data-book=night]) .lr-send {color:#142925}
    @media(max-width:360px){:host([data-book]) .lr-tbtn {padding:0 5px;font-size:12px}}
    @media(max-width:440px){.lr-tbtn{padding:0 7px;gap:3px}.lr-tbtn svg{display:none}.lr-toolbar{white-space:nowrap}}
  `;
  function mount({ host, shadow, on, notice, anchor, getTitle, closePanels }) {
    const root = document.documentElement,
      toggle = shadow.querySelector('.lr-read'),
      aa = shadow.querySelector('.lr-aa');
    const panel = shadow.querySelector('.lr-settings');
    let prefs = { ...defaults },
      text = null,
      path = [],
      spaces = [],
      touched = false;
    const controls = [...panel.querySelectorAll('[name]')];
    function sync() {
      if (!text) return;
      const [paper, color] = themes[prefs.theme];
      host.dataset.book = prefs.theme;
      root.setAttribute('data-lr-book',prefs.theme);
      for (const [k, v] of Object.entries({
        paper,
        color,
        face: fonts[prefs.face],
        size: prefs.size + 'px',
        leading: prefs.leading,
        measure: prefs.width + 'px',
      }))
        root.style.setProperty('--lr-' + k, v);
      for (const field of controls) {
        field.value = prefs[field.name];
        if (field.type === 'range')
          field.nextElementSibling.value = field.value + (field.name === 'leading' ? '' : ' px');
      }
    }
    function layout() {
      if (!text) return;
      const toc = !shadow.querySelector('.lr-toc').hidden,
        cmt = !shadow.querySelector('.lr-cmt').hidden;
      const before=text.getBoundingClientRect().width;
      const current=scrollY>50 ? text.querySelector('.lr-para-active') || anchor() : null;
      const y=current?.getBoundingClientRect().top;
      root.style.setProperty('--lr-left', toc ? '360px' : '0px');
      root.style.setProperty('--lr-right', cmt ? '360px' : '0px');
      root.toggleAttribute('data-lr-sheet', toc || cmt);
      if(current && before!==text.getBoundingClientRect().width) window.scrollBy(0,current.getBoundingClientRect().top-y);
    }
    function position(el) {
      if (!el || innerWidth >= 1100) return;
      const top = el.getBoundingClientRect().top;
      window.scrollBy(0, top - Math.max(16, (innerHeight * 0.55 - 70) * 0.28));
    }
    function switchMode(enable, remember = true) {
      if (enable === !!text) return;
      const current = anchor(),
        oldTop = current?.getBoundingClientRect().top;
      const wasScrolled = window.scrollY > 50;
      if (enable) {
        const candidates = [
          ...document.querySelectorAll('.txtcont,.posttext,.post-content,.article-content,article'),
        ];
        text = candidates
          .filter(
            (e) =>
              e.getClientRects().length &&
              e.querySelector('p[id^="p_"]') &&
              [...e.querySelectorAll('p[id^="p_"]')].some(
                (p) => p.getClientRects().length && p.textContent.trim(),
              ),
          )
          .sort((a, b) => (a.contains(b) ? 1 : b.contains(a) ? -1 : 0))[0];
        if (!text) {
          notice('没有找到可排版的正文，已保留原页');
          return;
        }
        const title = getTitle() || document.querySelector('h2,h1')?.textContent || document.title;
        for (let el = text.parentElement; el && el !== document.body; el = el.parentElement) {
          path.push(el);
          el.setAttribute('data-lr-path', '');
        }
        // Empty paragraphs can carry real comments. Keep them measurable.
        spaces = [...text.querySelectorAll('p[id]')].filter(
          (p) =>
            !p.querySelector('img,video,iframe') &&
            [...p.childNodes].every((n) => n.classList?.contains('lr-pbubble') || !n.textContent.trim()),
        );
        spaces.forEach((p) => p.setAttribute('data-lr-space', ''));
        text.setAttribute('data-lr-text', title);
        root.setAttribute('data-lr-book',prefs.theme);
        sync();
        layout();
      } else {
        closePanels();
        path.forEach((el) => el.removeAttribute('data-lr-path'));
        path = [];
        spaces.forEach((el) => el.removeAttribute('data-lr-space'));
        spaces = [];
        text.removeAttribute('data-lr-text');
        text = null;
        root.removeAttribute('data-lr-book');
        root.removeAttribute('data-lr-sheet');
        for (const k of ['paper', 'color', 'face', 'size', 'leading', 'measure', 'left', 'right'])
          root.style.removeProperty('--lr-' + k);
        delete host.dataset.book;
        panel.hidden = true;
        aa.setAttribute('aria-expanded', 'false');
      }
      aa.hidden = !enable;
      toggle.textContent = enable ? '返回原页' : '阅读模式';
      toggle.setAttribute('aria-pressed', String(enable));
      if (remember) chrome.storage.local.set({ 'lr.book.enabled': enable });
      if (current?.isConnected && wasScrolled)
        window.scrollBy(0, current.getBoundingClientRect().top - oldTop);
      if (enable) window.scrollTo(0, wasScrolled ? window.scrollY : 0);
    }
    function dismiss() {
      if (panel.hidden) return false;
      panel.hidden = true;
      aa.setAttribute('aria-expanded', 'false');
      aa.focus({ preventScroll: true });
      return true;
    }
    on(toggle, 'click', () => {
      touched = true;
      switchMode(!text);
    });
    on(aa, 'click', () => {
      panel.hidden = !panel.hidden;
      aa.setAttribute('aria-expanded', String(!panel.hidden));
    });
    on(panel, 'input', (e) => {
      const f = e.target;
      if (!controls.includes(f)) return;
      const el = anchor(),
        y = el?.getBoundingClientRect().top;
      prefs[f.name] = f.type === 'range' ? Number(f.value) : f.value;
      sync();
      if (el && scrollY > 50) window.scrollBy(0, el.getBoundingClientRect().top - y);
    });
    on(panel, 'change', () => chrome.storage.local.set({ [key]: prefs }));
    on(panel.querySelector('button'), 'click', () => {
      prefs = { ...defaults };
      sync();
      chrome.storage.local.set({ [key]: prefs });
    });
    on(
      document,
      'pointerdown',
      (e) => {
        if (!panel.hidden && !e.composedPath().includes(panel) && !e.composedPath().includes(aa)) dismiss();
      },
      true,
    );
    on(window, 'resize', () => {
      layout();
      if (!shadow.querySelector('.lr-cmt').hidden) position(document.querySelector('.lr-para-active'));
    });
    return {
      layout,
      position,
      dismiss,
      leave() {
        switchMode(false, false);
        touched = false;
      },
      restore() {
        chrome.storage.local.get([key, 'lr.book.enabled'], (data) => {
          if (!host.isConnected || touched || !data) return;
          for (const f of controls) {
            const v = data[key]?.[f.name];
            if (
              f.type === 'range'
                ? Number.isFinite(v) && v >= Number(f.min) && v <= Number(f.max)
                : [...f.options].some((o) => o.value === v)
            )
              prefs[f.name] = v;
          }
          if (data['lr.book.enabled']) switchMode(true, false);
        });
      },
    };
  }
  return { css, skin, mount };
})();
