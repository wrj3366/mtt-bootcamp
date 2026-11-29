#!/bin/sh
cat >/dev/null 2>&1 || true
if [ -n "$ANTIGRAVITY_LS_ADDRESS" ] && [ -n "$ANTIGRAVITY_CSRF_TOKEN" ]; then
  export PATH="/Users/jack/.nvm/versions/node/v22.22.0/bin:/usr/local/bin:$PATH"
  node -e 'import("/Users/jack/work/mtt-bootcamp/ag-bridge.mjs").then(m=>m.syncRuntimeFromEnv()).catch(()=>{})' >/dev/null 2>&1 || true
fi
printf '{}\n'
