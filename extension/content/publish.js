// One explicit reply to an existing paragraph comment. No background write channel.
const LR_PUBLISH = (() => {
  function body(article, c, text) {
    const ids = [article.postId, article.authorId, c.authorId, c.id];
    if (!ids.every((x) => /^[1-9]\d*$/.test(x)) || !text.trim() || text.length > 400)
      throw Error('Invalid reply');
    const escaped = text
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replace(/\r?\n/g, '<br>');
    const fields = {
      postId: 'number:' + article.postId,
      blogId: 'number:' + article.authorId,
      content: 'string:' + encodeURIComponent(escaped),
      replyToUserId: 'number:' + c.authorId,
      replyToResponseId: 'number:' + c.id,
    };
    const lines = [
      'callCount=1',
      'scriptSessionId=',
      'httpSessionId=',
      'c0-scriptName=PostBean',
      'c0-methodName=addPostResponse',
      'c0-id=0',
    ];
    const refs = Object.entries(fields).map(([key, value], i) => {
      const ref = 'c0-e' + (i + 1);
      lines.push(ref + '=' + value);
      return key + ':reference:' + ref;
    });
    lines.push(
      'c0-param0=Object_Object:{' + refs.join(',') + '}',
      'c0-param1=boolean:false',
      'c0-param2=boolean:false',
      'c0-param3=boolean:false',
      'batchId=1',
    );
    return lines.join('\n');
  }

  function receipt(raw, postId, parent, root = parent) {
    const match = /dwr\.engine\._remoteHandleCallback\('1','0',(s\d+)\);\s*$/.exec(raw);
    if (!match) return null;
    const values = {};
    for (const [, key, field, value] of raw.matchAll(
      /"(?:[^"\\]|\\.)*"|\b(s\d+)\.(id|code|postId|replyToResponseId|replyToL2ResponseId)=(-?\d+);/g,
    )) {
      if (key === match[1]) values[field] = value;
    }
    if (values.code === '1403' || values.id?.startsWith('-'))
      return {
        error:
          values.id === '-100'
            ? '发布太频繁，请稍后再试。'
            : 'LOFTER 拒绝了回复，请检查登录状态、评论权限和原评论。',
      };
    if (
      values.postId !== String(postId) ||
      values.replyToResponseId !== String(root) ||
      (String(parent) !== String(root) && values.replyToL2ResponseId !== String(parent)) ||
      !/^[1-9]\d*$/.test(values.id)
    )
      return null;
    return { id: values.id };
  }

  async function send(article, c, text) {
    const res = await fetch(location.origin + '/dwr/call/plaincall/PostBean.addPostResponse.dwr', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      mode: 'same-origin',
      credentials: 'same-origin',
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
      body: body(article, c, text),
    });
    if (res.status === 429 || res.type === 'opaqueredirect') {
      await chrome.runtime.sendMessage({ type: 'lr:limited', retryAfter: res.headers.get('Retry-After') });
      return null;
    }
    if (res.status === 401 || res.status === 403) return { error: '请先登录 LOFTER 并检查评论权限。' };
    const result = res.ok ? receipt(await res.text(), article.postId, c.id, c.root) : null;
    if (result?.error?.includes('频繁')) await chrome.runtime.sendMessage({ type: 'lr:limited' });
    return result;
  }
  return { body, receipt, send };
})();
