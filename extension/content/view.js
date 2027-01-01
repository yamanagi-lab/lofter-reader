'use strict';
const LR_VIEW = (() => {
  const TOOLBAR_ICONS = {
    toc:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">' +
      '<path d="M8 6h13M8 12h13M8 18h13"/>' +
      '<circle cx="3.5" cy="6" r="1.1" fill="currentColor" stroke="none"/>' +
      '<circle cx="3.5" cy="12" r="1.1" fill="currentColor" stroke="none"/>' +
      '<circle cx="3.5" cy="18" r="1.1" fill="currentColor" stroke="none"/>' +
      '</svg>',
    comment:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/>' +
      '</svg>',
  };

  const SHADOW_CSS = `
    :host {
      all: initial;
      --lr-accent: #008579;
      --lr-accent-strong: #006f67;
      --lr-accent-soft: #e2f8f4;
      --lr-ink: #282b2d;
      --lr-ink-2: #525759;
      --lr-muted: #707779;
      --lr-line: #e9edee;
      --lr-panel: #ffffff;
      --lr-panel-2: #f3f5f6;
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", "Segoe UI", sans-serif;
      font-size: 14px;
      line-height: 1.5;
      color: var(--lr-ink);
      -webkit-font-smoothing: antialiased;
      text-rendering: optimizeLegibility;
    }
    *, *::before, *::after { box-sizing: border-box; }
    [hidden] { display: none !important; }
    button { font: inherit; color: inherit; background: none; border: 0; padding: 0; margin: 0; cursor: pointer; }
    a { color: inherit; }
    ::selection { background: rgba(0, 133, 121, .18); }

    /* —— 侧栏 —— */
    .lr-panel {
      position: fixed;
      top: 16px;
      bottom: 16px;
      width: min(332px, calc(100vw - 24px));
      display: flex;
      flex-direction: column;
      background: var(--lr-panel);
      border: 1px solid rgba(31, 35, 40, .08);
      border-radius: 18px;
      box-shadow: 0 12px 42px #12232416, 0 2px 8px #12232408;
      overflow: hidden;
      pointer-events: auto;
      text-align: left;
    }
    .lr-toc { left:16px; --lr-slide:translateX(-52px); }
    .lr-cmt { right:16px; bottom:84px; --lr-slide:translateX(52px); background:var(--lr-panel-2); }
    .lr-panel {
      transition:transform .3s cubic-bezier(.22,1,.36,1), opacity .2s ease, display .3s allow-discrete;
    }
    .lr-panel[hidden] {
      opacity:0; transform:var(--lr-slide); pointer-events:none;
      transition-duration:.2s,.16s,.2s;
      transition-timing-function:cubic-bezier(.4,0,.7,.25),ease,linear;
    }
    @starting-style {
      .lr-panel:not([hidden]) {opacity:0; transform:var(--lr-slide)}
    }
    .lr-scroll {overscroll-behavior:contain}
    :is(button,a,textarea,select,input):focus-visible {outline:2px solid var(--lr-accent);outline-offset:2px}
    .lr-panel .lr-icon-btn {background:var(--lr-panel-2);width:30px;height:30px}
    .lr-cmt .lr-icon-btn {background:var(--lr-panel)}
    .lr-cmt .lr-panel-head {align-items:center;padding:13px 14px 10px 18px}
    .lr-cmt .lr-head-text {display:flex;gap:9px;align-items:baseline}
    .lr-cmt .lr-eyebrow {color:var(--lr-ink);font-size:17px;letter-spacing:0}
    .lr-cmt .lr-cmt-title {margin:0;color:var(--lr-muted);font-size:13px;font-weight:400}

    .lr-panel-head {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
      padding: 16px 12px 10px 18px;
      flex: none;
    }
    .lr-head-text { min-width: 0; flex: 1 1 auto; }
    .lr-eyebrow {
      font-size: 11px;
      font-weight: 650;
      letter-spacing: .1em;
      color: var(--lr-accent);
    }
    .lr-toc-name, .lr-cmt-title {
      margin: 4px 0 0;
      font-size: 16px;
      font-weight: 650;
      line-height: 1.4;
      color: var(--lr-ink);
      overflow-wrap: anywhere;
    }
    .lr-toc-meta { margin-top: 4px; font-size: 12px; color: var(--lr-muted); line-height: 1.5; }
    .lr-toc-meta b { color: var(--lr-ink-2); font-weight: 600; }
    .lr-icon-btn {
      flex: none;
      width: 28px;
      height: 28px;
      border-radius: 50%;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: var(--lr-muted);
      font-size: 13px;
      line-height: 1;
      transition: background-color .15s ease, color .15s ease;
    }
    .lr-icon-btn:hover { background: var(--lr-panel-2); color: var(--lr-ink); }
    .lr-icon-btn:focus-visible { outline: 2px solid var(--lr-accent); outline-offset: 1px; }

    .lr-scroll { scrollbar-width: thin; scrollbar-color: var(--lr-line) transparent; }
    .lr-scroll::-webkit-scrollbar { width: 8px; }
    .lr-scroll::-webkit-scrollbar-thumb { background: var(--lr-line); border-radius: 8px; border: 2px solid transparent; background-clip: padding-box; }
    .lr-scroll::-webkit-scrollbar-track { background: transparent; }

    /* —— 目录 —— */
    .lr-toc-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 2px 8px 12px; position: relative; }
    .lr-toc-list { list-style: none; margin: 0; padding: 0; }
    .lr-toc-li { margin: 0; padding: 0; }
    .lr-toc-item {
      position: relative;
      display: flex;
      align-items: flex-start;
      gap: 9px;
      padding: 12px 11px;
      border-radius: 10px;
      color: var(--lr-ink-2);
      text-decoration: none;
      font-size: 14px;
      line-height: 1.5;
      transition: background-color .12s ease, color .12s ease;
    }
    .lr-toc-item:hover { background: var(--lr-panel-2); color: var(--lr-ink); }
    .lr-toc-item:focus-visible { outline: 2px solid var(--lr-accent); outline-offset: -2px; }
    .lr-toc-num {
      flex: none;
      min-width: 22px;
      padding-top: 1px;
      font-size: 11.5px;
      font-variant-numeric: tabular-nums;
      color: var(--lr-muted);
      text-align: right;
    }
    .lr-toc-title {
      flex: 1 1 auto;
      min-width: 0;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
      overflow-wrap: anywhere;
    }
    .lr-toc-item[aria-current="true"] { background: var(--lr-accent-soft); color: var(--lr-accent-strong); font-weight: 600; }
    .lr-toc-item[aria-current="true"]::before {
      content: "";
      position: absolute;
      left: 0;
      top: 7px;
      bottom: 7px;
      width: 3px;
      border-radius: 0 3px 3px 0;
      background: var(--lr-accent);
    }
    .lr-toc-item[aria-current="true"] .lr-toc-num { color: var(--lr-accent); font-weight: 700; }

    .lr-toc-foot { flex: none; border-top: 1px solid var(--lr-line); padding: 9px 14px 12px; background: var(--lr-panel); }
    .lr-link-btn {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: 12.5px;
      font-weight: 600;
      color: var(--lr-accent-strong);
      padding: 4px 4px;
      border-radius: 6px;
    }
    .lr-link-btn:hover { text-decoration: underline; }
    .lr-link-btn:focus-visible { outline: 2px solid var(--lr-accent); outline-offset: 1px; }
    .lr-link-btn .lr-caret { display: inline-block; transition: transform .15s ease; font-size: 10px; }
    .lr-link-btn[aria-expanded="true"] .lr-caret { transform: rotate(180deg); }
    .lr-others { margin-top: 8px; display: flex; flex-direction: column; gap: 6px; max-height: 188px; overflow-y: auto; }
    .lr-other-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 7px 10px;
      border-radius: 9px;
      background: var(--lr-panel-2);
      color: var(--lr-ink-2);
      text-decoration: none;
      font-size: 12.5px;
      line-height: 1.45;
    }
    .lr-other-item:hover { background: var(--lr-panel-2); color: var(--lr-ink); }
    .lr-other-item.is-current { pointer-events: none; }
    .lr-other-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .lr-other-side { flex: none; font-size: 11.5px; color: var(--lr-muted); }
    .lr-other-item.is-current .lr-other-side { color: var(--lr-accent-strong); font-weight: 600; }
    .lr-other-state { font-size: 12px; color: var(--lr-muted); padding: 4px 4px 2px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }

    /* —— 状态块 —— */
    .lr-state {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 8px;
      padding: 34px 16px 26px;
      text-align: center;
      color: var(--lr-muted);
      font-size: 13px;
      line-height: 1.7;
    }
    .lr-state-icon {
      width: 36px;
      height: 36px;
      border-radius: 50%;
      background: var(--lr-panel-2);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: var(--lr-muted);
      font-size: 16px;
      flex: none;
    }
    .lr-state-title { color: var(--lr-ink-2); font-weight: 600; font-size: 14px; line-height: 1.5; }
    .lr-state-msg { max-width: 240px; overflow-wrap: anywhere; }
    .lr-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      min-height: 30px;
      padding: 4px 15px;
      border-radius: 999px;
      border: 1px solid rgba(0, 133, 121, .35);
      background: var(--lr-accent-soft);
      color: var(--lr-accent-strong);
      font-size: 12.5px;
      font-weight: 600;
      line-height: 1.4;
      transition: background-color .15s ease, border-color .15s ease;
    }
    .lr-btn:hover { background: var(--lr-accent-soft); border-color: rgba(0, 133, 121, .55); }
    .lr-btn:focus-visible { outline: 2px solid var(--lr-accent); outline-offset: 2px; }
    .lr-spinner {
      width: 18px;
      height: 18px;
      border-radius: 50%;
      border: 2px solid rgba(0, 133, 121, .18);
      border-top-color: var(--lr-accent);
      animation: lr-spin .8s linear infinite;
      flex: none;
    }
    @keyframes lr-spin { to { transform: rotate(360deg); } }

    /* —— 段评面板 —— */
    .lr-cmt-quote {
      flex: none;
      margin:0 10px 10px;
      padding:13px 15px;
      border-radius:15px;
      background:var(--lr-panel);
      color:var(--lr-ink);
      font-size:14px;
      line-height: 1.65;
      display: -webkit-box;
      -webkit-line-clamp: 3;
      -webkit-box-orient: vertical;
      overflow: hidden;
      overflow-wrap: anywhere;
    }
    .lr-cmt-body { flex:1 1 auto;min-height:0;overflow-y:auto;padding:0 10px 10px; }
    .lr-comment {padding:14px 14px 12px;background:var(--lr-panel);border-radius:16px;}
    .lr-comment + .lr-comment {margin-top:10px}
    .lr-comment > :is(.lr-c-text,.lr-c-foot) {margin-left:36px}
    .lr-comment > .lr-c-foot {gap:3px 10px;font-size:12px}
    .lr-comment > .lr-c-foot > .lr-compose-open {margin-left:auto}
    .lr-comment > .lr-c-foot > .lr-preview:not(.lr-compose-open) {order:1;flex-basis:100%;text-align:left;color:var(--lr-muted)}
    .lr-comment > .lr-c-foot > .lr-preview:not(.lr-compose-open)::before {content:"";display:inline-block;width:15px;border-top:1px solid currentColor;margin-right:6px;vertical-align:middle}
    .lr-comment > .lr-c-foot > .lr-preview:not(.lr-compose-open):hover {color:var(--lr-accent-strong)}
    .lr-cmt-head { display: flex; align-items: center; gap: 8px; min-width: 0; }
    .lr-avatar {
      flex: none;
      width: 28px;
      height: 28px;
      border-radius: 50%;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 11.5px;
      font-weight: 700;
      color: #fff;
      line-height: 1;
      user-select: none;
    }
    .lr-c-author { font-size: 13px; font-weight: 500; color: var(--lr-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
    .lr-tag-author {
      flex: none;
      font-size: 10px;
      font-weight: 650;
      color: var(--lr-accent-strong);
      background: var(--lr-accent-soft);
      border-radius: 4px;
      padding: 1px 5px;
      line-height: 1.5;
    }
    .lr-c-time { flex:none;font-size:12px; color: var(--lr-muted); white-space: nowrap; }
    .lr-c-text { margin: 2px 0 0; font-size: 15px; line-height: 1.65; color: var(--lr-ink); white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; }
    .lr-c-foot { margin-top: 7px; display: flex; align-items: center; flex-wrap: wrap; gap: 4px 12px; font-size: 11.5px; color: var(--lr-muted); line-height: 1.5; }
    .lr-c-like::before { content: "♡"; margin-right: 3px; color: currentColor; }
    .lr-preview {color:var(--lr-accent-strong);padding:3px 0;font-weight:550}
    .lr-compose { margin-top: 10px; }
    .lr-compose textarea { box-sizing:border-box; width:100%; resize:vertical; padding:9px; font-family:inherit; font-size:14px; line-height:1.6; color:var(--lr-ink); background:var(--lr-panel); border:1px solid var(--lr-line); border-radius:8px; }
    .lr-compose textarea:focus { outline:1px solid var(--lr-accent); }
    .lr-compose [role=status] { flex:1; min-width:55px; }
    .lr-send { color:white; background:var(--lr-accent-strong); padding:6px 10px; border-radius:12px; }
    .lr-send:disabled { opacity:.5; cursor:default; }
    .lr-preview:hover {text-decoration:underline}
    .lr-replies { margin-top: 8px; padding: 8px 10px; background: var(--lr-panel-2); border-radius: 10px; display: flex; flex-direction: column; gap: 7px; }
    .lr-reply { font-size: 12.5px; line-height: 1.6; color: var(--lr-ink-2); overflow-wrap: anywhere; }
    .lr-reply b { color: var(--lr-ink); font-weight: 600; }
    .lr-reply > .lr-compose-open { margin-left: 8px; }
    .lr-target { font-size: 12px; color: var(--lr-ink-2); overflow-wrap: anywhere; }
    .lr-cmt-footnote {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
      padding: 10px 2px 0;
      font-size: 12px;
      color: var(--lr-muted);
    }
    .lr-retry-link { color: var(--lr-accent-strong); font-weight: 600; text-decoration: underline; text-underline-offset: 2px; }

    /* —— 工具栏 —— */
    .lr-toolbar-wrap {
      z-index:3;
      position: fixed;
      right: 16px;
      bottom: 16px;
      display: flex;
      flex-direction: column;
      align-items: flex-end;
      gap: 8px;
      pointer-events: none;
    }
    .lr-toolbar-wrap > * { pointer-events: auto; }
    .lr-toolbar {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      padding: 5px;
      border-radius: 999px;
      border:1px solid var(--lr-line);
      color:var(--lr-ink);
      background:var(--lr-panel);
      box-shadow:0 6px 26px #1328281a,0 1px 5px #13282809;
    }
    .lr-tbtn {
      position: relative;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 32px;
      padding: 0 12px;
      border-radius: 999px;
      font-size: 13px;
      font-weight: 500;
      line-height: 1;
      color:var(--lr-ink);
      transition:background-color .17s ease,color .17s ease;
    }
    .lr-tbtn:hover {background:var(--lr-panel-2)}
    .lr-tbtn[aria-pressed="true"],.lr-tbtn[aria-expanded="true"] {background:var(--lr-accent-soft);color:var(--lr-accent-strong)}
    .lr-tbtn[disabled] {opacity:.6;cursor:default}
    .lr-tbtn svg {width:17px;height:17px;flex:none;display:block}
    .lr-tbtn.is-error::after {
      content: "";
      position: absolute;
      top: 5px;
      right: 5px;
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: #ffb3a8;
    }
    .lr-tbtn[aria-pressed="true"].is-error::after { background: #fff; }
    .lr-tsep {width:1px;height:18px;background:var(--lr-line);margin:0 3px;flex:none}
    .lr-exit-btn {padding:0 11px;color:var(--lr-muted)}
    .lr-spin {
      width: 12px;
      height: 12px;
      border-radius: 50%;
      border: 1.6px solid var(--lr-line);
      border-top-color: var(--lr-accent);
      animation: lr-spin .8s linear infinite;
      flex: none;
    }

    /* —— 继续阅读卡片 —— */
    .lr-resume {
      display: flex;
      align-items: stretch;
      max-width: min(310px, calc(100vw - 32px));
      background: var(--lr-panel);
      border: 1px solid rgba(31, 35, 40, .08);
      border-radius: 14px;
      box-shadow: 0 14px 34px rgba(31, 35, 40, .18);
      overflow: hidden;
      animation: lr-rise .2s ease-out;
    }
    .lr-resume-main { display: flex; flex-direction: column; gap: 2px; padding: 9px 14px 10px; text-align: left; min-width: 0; flex: 1 1 auto; }
    .lr-resume-main:hover { background: var(--lr-panel-2); }
    .lr-resume-main:focus-visible { outline: 2px solid var(--lr-accent); outline-offset: -2px; }
    .lr-resume-eyebrow { font-size: 11px; font-weight: 650; letter-spacing: .04em; color: var(--lr-accent); }
    .lr-resume-title { font-size: 13px; font-weight: 550; color: var(--lr-ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 236px; }
    .lr-resume-clear {
      flex: none;
      width: 36px;
      border-left: 1px solid var(--lr-line);
      color: var(--lr-muted);
      font-size: 12px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      transition: background-color .15s ease, color .15s ease;
    }
    .lr-resume-clear:hover { background: var(--lr-panel-2); color: var(--lr-ink); }
    .lr-resume-clear:focus-visible { outline: 2px solid var(--lr-accent); outline-offset: -2px; }

    /* —— 轻提示 —— */
    .lr-notice {
      display: flex;
      align-items: center;
      gap: 10px;
      max-width: min(340px, calc(100vw - 32px));
      padding: 9px 10px 9px 13px;
      border-radius: 12px;
      background: rgba(26, 26, 30, .95);
      color: #fff;
      font-size: 12.5px;
      line-height: 1.5;
      box-shadow: 0 12px 30px rgba(0, 0, 0, .24);
      animation: lr-rise .2s ease-out;
    }
    .lr-notice-text { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
    .lr-notice-action { flex: none; color: #ffb3a8; font-weight: 650; padding: 2px 5px; border-radius: 6px; white-space: nowrap; }
    .lr-notice-action:hover { color: #fff; text-decoration: underline; }
    .lr-notice-action:focus-visible { outline: 2px solid #fff; outline-offset: 1px; }
    .lr-notice-close { flex: none; color: rgba(255, 255, 255, .55); font-size: 12px; padding: 3px 5px; border-radius: 6px; }
    .lr-notice-close:hover { color: #fff; }

    @keyframes lr-rise { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }

    @media (min-width:1100px) and (min-height:541px) {
      .lr-cmt {bottom:auto;max-height:calc(100dvh - 100px)}
    }
    @media (min-width:1400px) {
      .lr-panel {width:min(332px,calc(50vw - 392px))}
    }
    @media (max-width:1099px) {
      .lr-panel {top:auto;bottom:76px;height:min(49dvh,440px);width:min(440px, calc(100vw - 24px));--lr-slide:translateY(44px)}
      .lr-toc {left:12px}
      .lr-cmt {right:12px}
      .lr-toolbar-wrap {bottom:12px;right:12px}
      .lr-cmt-quote {-webkit-line-clamp:2}
    }
    @media (max-width:640px) {
      .lr-resume-title {max-width:190px}
      .lr-panel {width:calc(100vw - 24px)}
      .lr-comment > :is(.lr-c-text,.lr-c-foot) {margin-left:36px}
    }
    @media(max-height:540px) {
      .lr-panel {height:auto;top:8px;bottom:66px}
      .lr-cmt-quote {-webkit-line-clamp:1;padding-block:6px}
      .lr-cmt .lr-panel-head {padding-block:6px}
    }
    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after { animation-duration: .001ms !important; transition-duration: .001ms !important; }
    }
  `;

  const PAGE_CSS = `
    .lr-pbubble {
      display: inline-flex !important;
      align-items: center !important;
      justify-content: center !important;
      box-sizing:border-box!important;
      min-width:22px!important;
      height:19px!important;
      padding: 0 7px !important;
      margin: 0 0 0 6px !important;
      vertical-align: .12em!important;
      border-radius:12px 12px 12px 3px!important;
      border:1px solid #b7bcbe!important;
      background:transparent!important;
      color:#73797b!important;
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", sans-serif !important;
      font-size: 11.5px !important;
      font-weight: 650 !important;
      font-style: normal !important;
      line-height: 1 !important;
      letter-spacing: 0 !important;
      text-indent: 0 !important;
      text-transform: none !important;
      text-decoration: none !important;
      text-shadow: none !important;
      box-shadow: none !important;
      cursor: pointer !important;
      -webkit-user-select: none;
      user-select: none;
      transition: background-color .15s ease, color .15s ease, border-color .15s ease, transform .15s ease;
    }
    .lr-pbubble:focus-visible {outline:2px solid #008579!important;outline-offset:3px}
    .lr-pbubble:hover,.lr-pbubble[aria-pressed="true"] {
      color:#875300!important;border-color:#d7a348!important;background:#fff4dc!important;
    }
    html[data-lr-book] [data-lr-text] .lr-pbubble {font-size:12px!important;line-height:1!important}
    html[data-lr-book] .lr-pbubble:not(:hover)[aria-pressed="false"] {color:#727779!important}
    html[data-lr-book=night] .lr-pbubble:not(:hover)[aria-pressed="false"] {color:#c4cbce!important;border-color:#8b9093!important}
    .lr-para-active {background-color:rgba(246,188,66,.13)!important;border-radius:4px}
    .lr-para-flash { animation: lr-para-flash 1.7s ease-out 1; }
    @keyframes lr-para-flash {
      0%, 30% { background-color: rgba(0, 133, 121, .2) !important; }
      100% { background-color: transparent !important; }
    }
    @media (prefers-reduced-motion: reduce) {
      .lr-pbubble {transition:none!important}
      .lr-para-flash { animation: none; background-color: rgba(0, 133, 121, .14) !important; }
    }
  `;

  const SHADOW_HTML = `
    <style>${SHADOW_CSS}${LR_READING.skin}</style>
    <section class="lr-settings" aria-label="阅读设置" hidden>
      <header><strong>阅读设置</strong><button type="button">恢复默认</button></header>
      <label>字体<select name="face"><option value="serif">宋体</option><option value="sans">黑体</option></select></label>
      <label>字号<input type="range" min="14" max="30" name="size"><output></output></label>
      <label>行距<input type="range" min="1.4" max="2.6" step="0.1" name="leading"><output></output></label>
      <label>栏宽<input type="range" min="440" max="920" step="20" name="width"><output></output></label>
      <label>纸色<select name="theme"><option value="paper">米白</option><option value="white">纯白</option><option value="night">夜间</option></select></label>
    </section>
    <div class="lr-toolbar-wrap">
      <div class="lr-resume" hidden>
        <button class="lr-resume-main" type="button">
          <span class="lr-resume-eyebrow">继续阅读</span>
          <span class="lr-resume-title"></span>
        </button>
        <button class="lr-resume-clear" type="button" title="清除这条阅读记录" aria-label="清除这条阅读记录">✕</button>
      </div>
      <div class="lr-notice" hidden role="status" aria-live="polite"></div>
      <div class="lr-toolbar" role="toolbar" aria-label="LOFTER 阅读增强">
        <button class="lr-tbtn lr-read" type="button" aria-pressed="false">阅读模式</button>
        <button class="lr-tbtn lr-aa" type="button" aria-expanded="false" aria-label="阅读设置" hidden>Aa</button>
        <button class="lr-tbtn lr-toc-btn" type="button" aria-pressed="false" hidden>${TOOLBAR_ICONS.toc}<span class="lr-tbtn-label">目录</span></button>
        <button class="lr-tbtn lr-cmt-btn" type="button" aria-pressed="false">${TOOLBAR_ICONS.comment}<span class="lr-tbtn-label">段评</span></button>
        <span class="lr-tsep" aria-hidden="true"></span>
        <button class="lr-tbtn lr-exit-btn" type="button" title="退出增强模式（移除新增控件与样式）" aria-label="退出增强模式">✕</button>
      </div>
    </div>
    <aside class="lr-panel lr-toc" hidden aria-label="合集目录">
      <header class="lr-panel-head">
        <div class="lr-head-text">
          <div class="lr-eyebrow">合集目录</div>
          <h2 class="lr-toc-name">目录</h2>
          <div class="lr-toc-meta"></div>
        </div>
        <button class="lr-icon-btn lr-toc-close" type="button" aria-label="关闭目录" title="关闭目录">✕</button>
      </header>
      <div class="lr-toc-body lr-scroll">
        <div class="lr-state lr-toc-state" hidden></div>
        <ol class="lr-toc-list" hidden></ol>
      </div>
      <footer class="lr-toc-foot">
        <button class="lr-link-btn lr-others-btn" type="button" aria-expanded="false">作者的其他合集 <span class="lr-caret" aria-hidden="true">▾</span></button>
        <div class="lr-others" hidden></div>
      </footer>
    </aside>
    <aside class="lr-panel lr-cmt" hidden aria-label="段落评论">
      <header class="lr-panel-head">
        <div class="lr-head-text">
          <div class="lr-eyebrow">段评</div>
          <h2 class="lr-cmt-title">段落评论</h2>
        </div>
        <button class="lr-icon-btn lr-cmt-close" type="button" aria-label="关闭段评" title="关闭段评（Esc）">✕</button>
      </header>
      <blockquote class="lr-cmt-quote" hidden></blockquote>
      <div class="lr-cmt-body lr-scroll" role="list" aria-live="polite"></div>
    </aside>
  `;

  return { SHADOW_HTML, PAGE_CSS };
})();
