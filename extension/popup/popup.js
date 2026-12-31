'use strict';

const SETTINGS_KEY = 'lr.settings.v1';
const RESUME_PREFIX = 'lr.resume.v1.';

const $ = (id) => document.getElementById(id);

function sendToTab(tabId, msg) {
  return new Promise((resolve) => {
    try {
      chrome.tabs.sendMessage(tabId, msg, (resp) => {
        const le = chrome.runtime.lastError;
        if (le || !resp) resolve(null);
        else resolve(resp);
      });
    } catch (err) {
      resolve(null);
    }
  });
}

async function getActiveTab() {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    return tabs && tabs[0] ? tabs[0] : null;
  } catch (err) {
    return null;
  }
}

function storageGet(keys) {
  return new Promise((resolve) => chrome.storage.local.get(keys, (v) => resolve(v || {})));
}
function storageSet(obj) {
  return new Promise((resolve) => chrome.storage.local.set(obj, () => resolve()));
}
function storageRemove(keys) {
  return new Promise((resolve) => chrome.storage.local.remove(keys, () => resolve()));
}

let activeTab = null;
let status = null;

async function refresh() {
  activeTab = await getActiveTab();
  status = null;
  if (activeTab && typeof activeTab.id === 'number') {
    const resp = await sendToTab(activeTab.id, { type: 'lr:getStatus' });
    if (resp && resp.ok) status = resp.data;
  }
  $('openDiagnostic').disabled = !status?.article;
  $('openDiagnostic').title = status?.article ? '检查当前文章' : '请先打开一篇文章';
  renderPageState();
  const until=(await storageGet('lr.pauseUntil'))['lr.pauseUntil'];
  if(until>Date.now()){
    $('openDiagnostic').disabled=true;
    $('pageStateText').textContent='插件联网已暂停';
    $('openDiagnostic').title='暂停至 '+new Date(until).toLocaleString();
    $('pageHint').textContent='保护期至 '+new Date(until).toLocaleString()+'，到时不会自动重试。';
  }
  await refreshResume();
}

function renderPageState() {
  const dot = $('pageDot');
  const text = $('pageStateText');
  const titleEl = $('pageTitle');
  const btn = $('toggleEnhance');
  const hint = $('pageHint');

  dot.className = 'pp-dot';
  titleEl.hidden = true;
  titleEl.textContent = '';
  btn.hidden = true;
  hint.textContent = '';

  if (!status) {
    dot.classList.add('is-off');
    text.textContent = '当前不在 LOFTER 文章页';
    hint.textContent = '打开任意 *.lofter.com/post/ 文章页后即可使用。';
    return;
  }
  if (!status.supported) {
    dot.classList.add('is-off');
    text.textContent = '这个地址不是文章页';
    hint.textContent = '仅支持 *.lofter.com/post/<作者>_<文章> 形式的文章页。';
    return;
  }

  if (status.title) {
    titleEl.textContent = status.title;
    titleEl.hidden = false;
  }

  btn.hidden = false;

  if (!status.enabled) {
    dot.classList.add('is-off');
    text.textContent = '本页增强已关闭';
    hint.textContent = '关闭后已移除新增控件与样式，原网页不受影响。';
    btn.textContent = '重新开启本页增强';
    return;
  }

  let sub = [];
  if (status.detailStatus==='idle') sub.push('点击目录或段评后才联网读取');
  else if (status.hasCollection) sub.push('合集目录可用');
  else if (status.detailStatus === 'error') sub.push('文章信息读取失败，目录暂不可用');
  else if (status.detailStatus === 'ok') sub.push('本文不在合集内，段评可独立使用');
  if (status.commentsEnabled && status.countsError) sub.push('段评加载失败');
  else if (status.commentsEnabled) sub.push('段评已开启');

  dot.classList.add('is-on');
  text.textContent = '增强模式已开启';
  hint.textContent = sub.length ? sub.join(' · ') : '正在读取文章信息…';
  btn.textContent = '关闭本页增强';
}

async function refreshResume() {
  const store = await storageGet([SETTINGS_KEY]);
  const v = store[SETTINGS_KEY];
  const resumeEnabled = !(v && v.resumeEnabled === false);
  $('resumeEnabled').checked = resumeEnabled;

  const all = await storageGet(null);
  const keys = Object.keys(all).filter((k) => k.startsWith(RESUME_PREFIX));
  const countEl = $('resumeCount');
  const clearBtn = $('clearResume');
  if (keys.length === 0) {
    countEl.textContent = '本机暂无阅读记录';
    clearBtn.disabled = true;
  } else {
    countEl.textContent = `本机已记录 ${keys.length} 个合集`;
    clearBtn.disabled = false;
  }
}

$('resumeEnabled').addEventListener('change', async (e) => {
  const resumeEnabled = !!e.target.checked;
  await storageSet({ [SETTINGS_KEY]: { resumeEnabled } });
  await refreshResume();
});

$('clearResume').addEventListener('click', async () => {
  const all = await storageGet(null);
  const keys = Object.keys(all).filter((k) => k.startsWith(RESUME_PREFIX));
  if (!keys.length) return;
  await storageRemove(keys);
  await refreshResume();
  const countEl = $('resumeCount');
  countEl.textContent = `已清除 ${keys.length} 条阅读记录`;
});

$('toggleEnhance').addEventListener('click', async () => {
  if (!status || !activeTab || typeof activeTab.id !== 'number') return;
  const btn = $('toggleEnhance');
  btn.disabled = true;
  const wantEnabled = !status.enabled;
  const resp = await sendToTab(activeTab.id, { type: 'lr:setEnabled', enabled: wantEnabled });
  if (resp && resp.ok) status = resp.data;
  btn.disabled = false;
  renderPageState();
});

$('openDiagnostic').addEventListener('click', () => {
  if (!status?.article) return;
  const {authorId,postId}=status.article;
  chrome.tabs.create({url:chrome.runtime.getURL('diagnostic.html')+'#'+authorId+'/'+postId});
});

$('version').textContent = `v${chrome.runtime.getManifest().version}`;

refresh();
