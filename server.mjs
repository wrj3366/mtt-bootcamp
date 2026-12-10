// Local server for MTT Bootcamp: serves index.html, bridges to local Antigravity (财哥),
// syncs course/table progress with the Antigravity Sidecar plugin, and forwards external AI requests.
// Usage: node server.mjs   then open http://127.0.0.1:8787
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, extname } from 'node:path';
import {
  antigravityChat,
  computeLeakStats,
  listSessionArchives,
  openCaigeConversation,
  patchSharedStore,
  probeAntigravity,
  readLiveSpot,
  readSessionArchive,
  readSharedStore,
  saveSessionArchive,
  syncRuntimeFromEnv,
  writeLiveSpot,
} from './ag-bridge.mjs';

syncRuntimeFromEnv();

const PORT = Number(process.env.PORT) || 8787;
const ROOT = dirname(fileURLToPath(import.meta.url));
// Only these external API hosts are forwarded to. Add more with MTT_ALLOW_HOSTS=host1,host2
const ALLOW = new Set([
  'api.deepseek.com', 'dashscope.aliyuncs.com', 'api.moonshot.cn', 'open.bigmodel.cn',
  'api.siliconflow.cn', 'ark.cn-beijing.volces.com', 'api.openai.com', 'localhost', '127.0.0.1',
  ...(process.env.MTT_ALLOW_HOSTS || '').split(',').map(s => s.trim()).filter(Boolean),
]);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

async function readBody(req, limit = 2 << 20) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > limit) throw new Error('请求太大'); chunks.push(c); }
  return Buffer.concat(chunks).toString('utf8');
}

async function proxyChat(req, res) {
  let base, key, body;
  try { ({ base, key, body } = JSON.parse(await readBody(req))); } catch { return send(res, 400, { error: { message: '请求格式不对' } }); }

  // Route to local Antigravity (财哥) when selected
  if (String(base || '').startsWith('antigravity://')) {
    try {
      const content = await antigravityChat({
        messages: body?.messages || [],
        model: body?.model || 'flash',
      });
      return send(res, 200, {
        choices: [{ index: 0, message: { role: 'assistant', content } }],
      });
    } catch (e) {
      return send(res, 502, { error: { message: e?.message || '调用本地财哥失败' } });
    }
  }

  let url;
  try { url = new URL(String(base).replace(/\/+$/, '') + '/chat/completions'); } catch { return send(res, 400, { error: { message: '接口地址无效' } }); }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (!ALLOW.has(url.hostname) || (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) {
    return send(res, 403, { error: { message: `本地服务不转发到 ${url.host}。如需使用，请用 MTT_ALLOW_HOSTS=${url.hostname} node server.mjs 启动。` } });
  }
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(90_000),
    });
    send(res, r.status, await r.text(), r.headers.get('content-type') || 'application/json');
  } catch (e) {
    send(res, 502, { error: { message: `连接 ${url.host} 失败：${e.message}` } });
  }
}

async function handleAskCaige(req, res) {
  let data;
  try { data = JSON.parse(await readBody(req)); } catch { return send(res, 400, { error: { message: '请求格式不对' } }); }
  try {
    const out = await openCaigeConversation(data);
    send(res, 200, out);
  } catch (e) {
    send(res, 502, { error: { message: e?.message || '发起财哥复盘会话失败' } });
  }
}

const server = http.createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  if (req.method === 'GET' && path === '/api/health') {
    const ag = await probeAntigravity();
    return send(res, 200, { ok: true, mtt: true, antigravity: ag.available, surface: 'web' });
  }
  if (req.method === 'GET' && path === '/api/store') {
    return send(res, 200, { store: readSharedStore() });
  }
  if (req.method === 'POST' && path === '/api/store') {
    try {
      const data = JSON.parse(await readBody(req));
      return send(res, 200, { ok: true, store: patchSharedStore(data?.patch || data) });
    } catch {
      return send(res, 400, { error: { message: '存档数据格式错误' } });
    }
  }
  if (req.method === 'GET' && path === '/api/spot') {
    return send(res, 200, { spot: readLiveSpot() });
  }
  if (req.method === 'POST' && path === '/api/spot') {
    try {
      const data = JSON.parse(await readBody(req));
      return send(res, 200, { ok: true, spot: writeLiveSpot(data) });
    } catch {
      return send(res, 400, { error: { message: '牌局快照格式错误' } });
    }
  }
  if (req.method === 'GET' && path === '/api/sessions') {
    return send(res, 200, { sessions: listSessionArchives() });
  }
  if (req.method === 'GET' && path === '/api/stats') {
    return send(res, 200, { ok: true, stats: computeLeakStats() });
  }
  if (req.method === 'GET' && path === '/api/session') {
    const id = new URL(req.url, 'http://x').searchParams.get('id') || 'latest';
    const session = readSessionArchive(id);
    return session ? send(res, 200, { session }) : send(res, 404, { error: { message: '未找到该场记录' } });
  }
  if (req.method === 'POST' && path === '/api/session') {
    try {
      const data = JSON.parse(await readBody(req));
      const saved = saveSessionArchive(data);
      return saved ? send(res, 200, { ok: true, ...saved }) : send(res, 400, { error: { message: '复盘记录格式错误' } });
    } catch {
      return send(res, 400, { error: { message: '复盘记录格式错误' } });
    }
  }
  if (req.method === 'POST' && path === '/api/chat') return proxyChat(req, res);
  if (req.method === 'POST' && path === '/api/ask-caige') return handleAskCaige(req, res);
  if (req.method !== 'GET') return send(res, 405, { error: { message: 'Method not allowed' } });
  const name = path === '/' ? 'index.html' : path.slice(1);
  if (!/^[\w.-]+$/.test(name) || name.startsWith('.') || name === 'ag-bridge.mjs' || name === 'server.mjs') {
    return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
  }
  try {
    let content = await readFile(join(ROOT, name));
    if (name === 'index.html') {
      const html = content.toString('utf8');
      const webBoot = `<script>window.__MTT_SURFACE__='web';</script>`;
      content = html.includes('</head>') ? html.replace('</head>', `${webBoot}\n</head>`) : webBoot + html;
    }
    send(res, 200, content, TYPES[extname(name)] || 'application/octet-stream');
  }
  catch { send(res, 404, 'Not found', 'text/plain; charset=utf-8'); }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`MTT 训练营已启动：http://127.0.0.1:${PORT}`);
  console.log('已内置「财哥（Antigravity 本地 · 免 Key）」通道，打开页面即可直接使用。按 Ctrl+C 停止。');
});
