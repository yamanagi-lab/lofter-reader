#!/usr/bin/env bash
# Use an isolated Chrome for Testing profile, synthetic pages and a mock worker.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${CHROME_BIN:?Set CHROME_BIN to a Chrome for Testing executable}"
profile=$(mktemp -d "${TMPDIR:-/tmp}/lr-offline.XXXXXX")
cp -R extension "$profile/extension"
python3 - "$profile/extension" <<'PY'
from pathlib import Path
import sys
root=Path(sys.argv[1])
for p in root.rglob('*'):
    if p.suffix in ['.js','.json']:
        p.write_text(p.read_text().replace('lofter.com','demo.invalid').replace(r'lofter\.com',r'demo\.invalid'))
p=root/'background.js'
p.write_text("""var mockRequests=[];
async function fetch(url){
 mockRequests.push(Date.now());
 const data=url.includes('detail.api')?{response:{posts:[{id:2,blogId:1,content:'<p id="p_a">Sample</p>'}]}}:
 url.includes('Counts')?{code:0,data:{list:[{pid:'p_a',count:2}]}}:
 {code:0,data:{list:[{id:url.includes('offset=0')?10:11,postId:2,blogId:1,pid:'p_a',content:'comment'}]}};
 return {status:200,ok:true,text:async()=>JSON.stringify(data)};
}
"""+p.read_text())
PY
"$CHROME_BIN" --headless=new --disable-background-networking --disable-gpu \
 --host-resolver-rules="MAP * ~NOTFOUND" --no-proxy-server --remote-debugging-port=0 \
 --user-data-dir="$profile" --load-extension="$profile/extension" \
 --disable-extensions-except="$profile/extension" about:blank >"$profile/log" 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true' EXIT
for i in {1..100}; do
  if [[ -s "$profile/DevToolsActivePort" ]]; then break; fi
  kill -0 "$pid" 2>/dev/null || break
  sleep .1
done
if [[ ! -s "$profile/DevToolsActivePort" ]]; then tail "$profile/log"; exit 1; fi
CDP_PORT=$(head -1 "$profile/DevToolsActivePort")
export CDP_PORT
export LR_OUT="$profile"
echo "Test profile $profile"
node tests/offline.mjs
