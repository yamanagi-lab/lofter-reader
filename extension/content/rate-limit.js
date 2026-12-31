// The redirect page is a stop signal only. Never reload or probe it.
if (window.top === window && location.pathname === '/front/blog/post-redirect/rate-limiting') {
  chrome.runtime.sendMessage({ type: 'lr:limited' }).catch(() => {});
}
