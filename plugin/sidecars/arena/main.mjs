/**
 * Native Sidecar Aux-Pane backend for `mtt-bootcamp`.
 * Shares `index.html` and `ag-bridge.mjs` directly from `/Users/jack/work/mtt-bootcamp`.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SidecarApp, Response } from 'sidecar_sdk';
import {
  antigravityChat,
  openCaigeConversation,
  patchSharedStore,
  probeAntigravity,
  readSharedStore,
  syncRuntimeFromEnv,
} from '/Users/jack/work/mtt-bootcamp/ag-bridge.mjs';

syncRuntimeFromEnv();

const REPO_ROOT = '/Users/jack/work/mtt-bootcamp';
const ALLOW = new Set([
  'api.deepseek.com', 'dashscope.aliyuncs.com', 'api.moonshot.cn', 'open.bigmodel.cn',
  'api.siliconflow.cn', 'ark.cn-beijing.volces.com', 'api.openai.com', 'localhost', '127.0.0.1',
  ...(process.env.MTT_ALLOW_HOSTS || '').split(',').map((s) => s.trim()).filter(Boolean),
]);

function parseBody(data) {
  if (!data) return {};
  if (typeof data === 'string') {
    try { return JSON.parse(data); } catch { return {}; }
  }
  return typeof data === 'object' ? data : {};
}

function jsonErr(status, message) {
  return new Response(JSON.stringify({ error: { message } }), {
    status,
    contentType: 'application/json; charset=utf-8',
  });
}

const app = new SidecarApp();

app.page('/', () => {
  const html = readFileSync(join(REPO_ROOT, 'index.html'), 'utf8');
  const bootScript = `<script>window.__MTT_INITIAL_STORE__=${JSON.stringify(readSharedStore()).replace(/</g, '\\u003c')};</script>`;
  return html.includes('</head>') ? html.replace('</head>', `${bootScript}\n</head>`) : bootScript + html;
});

app.api(
  '/api/health',
  async () => {
    const ag = await probeAntigravity();
    return { ok: true, mtt: true, antigravity: ag.available, surface: 'sidecar' };
  },
  'GET',
);

app.api(
  '/api/store',
  () => ({ store: readSharedStore() }),
  'GET',
);

app.api(
  '/api/store',
  (raw = {}) => {
    const data = parseBody(raw);
    return { ok: true, store: patchSharedStore(data?.patch || data) };
  },
  'POST',
);

app.api(
  '/api/chat',
  async (raw = {}) => {
    const { base, key, body } = parseBody(raw);
    if (String(base || '').startsWith('antigravity://')) {
      try {
        const content = await antigravityChat({
          messages: body?.messages || [],
          model: body?.model || 'flash',
        });
        return {
          choices: [{ index: 0, message: { role: 'assistant', content } }],
        };
      } catch (e) {
        return jsonErr(502, e?.message || '调用本地财哥失败');
      }
    }

    let url;
    try {
      url = new URL(String(base || '').replace(/\/+$/, '') + '/chat/completions');
    } catch {
      return jsonErr(400, '接口地址无效');
    }
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    if (!ALLOW.has(url.hostname) || (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) {
      return jsonErr(403, `不允许转发到 ${url.host}`);
    }
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(key ? { Authorization: `Bearer ${key}` } : {}),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(90_000),
      });
      return new Response(await r.text(), {
        status: r.status,
        contentType: r.headers.get('content-type') || 'application/json; charset=utf-8',
      });
    } catch (e) {
      return jsonErr(502, `连接 ${url.host} 失败：${e.message}`);
    }
  },
  'POST',
);

app.api(
  '/api/ask-caige',
  async (raw = {}) => {
    const data = parseBody(raw);
    try {
      return await openCaigeConversation(data);
    } catch (e) {
      return jsonErr(502, e?.message || '发起财哥复盘会话失败');
    }
  },
  'POST',
);

app.run();
