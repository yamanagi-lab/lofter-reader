// Only the extension worker can address this isolated listener. No page messaging.
(() => {
  if (window.top === window || location.pathname !== '/comment.do') return;
  const params = new URLSearchParams(location.search);
  const token = crypto.randomUUID();
  chrome.runtime.onMessage.addListener((msg, sender, respond) => {
    if (
      sender.id !== chrome.runtime.id ||
      sender.tab ||
      !msg?.article ||
      params.get('pid') !== msg.article.postId ||
      params.get('bid') !== msg.article.authorId
    )
      return;
    if (msg.type === 'lr:frameProbe') {
      respond({ token });
      return;
    }
    if (msg.type !== 'lr:framePublish' || msg.token !== token) return;
    LR_PUBLISH.send(msg.article, msg.target, msg.text).then(respond, () => respond(null));
    return true;
  });
})();
