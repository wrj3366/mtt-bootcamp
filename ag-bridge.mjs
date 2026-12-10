// Shared Antigravity local bridge & persistent store for MTT Bootcamp
// Used by both `server.mjs` (browser http://127.0.0.1:8787) and the Antigravity Sidecar plugin.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_DATA_DIR = resolveAppDataDir();
const DATA_DIR = join(APP_DATA_DIR, 'mtt-bootcamp');
const RUNTIME_FILE = join(DATA_DIR, 'runtime.json');
const STORE_FILE = join(DATA_DIR, 'store.json');
const REPO_DIR = dirname(fileURLToPath(import.meta.url));
const LIVE_SPOT_FILE = join(REPO_DIR, '.mtt-live-spot.json');
const SESSIONS_DIR = join(REPO_DIR, '.mtt-sessions');
const SESSIONS_INDEX = join(SESSIONS_DIR, 'index.json');
const SESSIONS_LATEST = join(SESSIONS_DIR, 'latest.json');
const VALID_TIERS = new Set(['flash_lite', 'flash', 'pro']);

function resolveAppDataDir() {
  const execDir = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR || '';
  if (execDir) {
    // <appData>/sidecar_data/<plugin>/<sidecar>/data -> walk up to <appData>
    let cur = execDir;
    for (let i = 0; i < 6; i++) {
      const p = dirname(cur);
      if (!p || p === cur) break;
      if (existsSync(join(p, 'brain'))) return p;
      cur = p;
    }
  }
  return join(homedir(), '.gemini', 'antigravity');
}

function ensureDataDir() {
  if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
}

function writeJsonAtomic(filePath, obj, mode = 0o600) {
  ensureDataDir();
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(obj, null, 2), { encoding: 'utf8', mode });
  renameSync(tmp, filePath);
}

export function syncRuntimeFromEnv() {
  const lsAddress = (process.env.ANTIGRAVITY_LS_ADDRESS || '').trim();
  const csrfToken = (process.env.ANTIGRAVITY_CSRF_TOKEN || '').trim();
  const projectId = (process.env.ANTIGRAVITY_PROJECT_ID || '').trim();
  if (lsAddress && csrfToken) {
    try {
      writeJsonAtomic(RUNTIME_FILE, {
        lsAddress,
        csrfToken,
        projectId,
        updatedAt: Date.now(),
      });
    } catch {
      // ignore write failure in restricted envs
    }
    return { lsAddress, csrfToken, projectId };
  }
  try {
    if (existsSync(RUNTIME_FILE)) {
      const cached = JSON.parse(readFileSync(RUNTIME_FILE, 'utf8'));
      if (cached?.lsAddress && cached?.csrfToken) return cached;
    }
  } catch {
    // ignore corrupt cache
  }
  return { lsAddress: '', csrfToken: '', projectId: '' };
}

export async function probeAntigravity() {
  const rt = syncRuntimeFromEnv();
  if (!rt.lsAddress || !rt.csrfToken) return { available: false, reason: '未检测到 Antigravity 运行参数' };
  try {
    const r = await fetch(`http://${rt.lsAddress}/healthz`, {
      method: 'GET',
      signal: AbortSignal.timeout(2000),
    });
    return { available: r.ok, lsAddress: rt.lsAddress };
  } catch (e) {
    return { available: false, reason: e?.message || '无法连接本机 Antigravity 服务' };
  }
}

async function callConversationRpc(method, payload, timeoutMs = 15000) {
  const rt = syncRuntimeFromEnv();
  if (!rt.lsAddress || !rt.csrfToken) {
    throw new Error('未检测到 Antigravity 会话凭证，请在 Antigravity 内启动服务或使用右侧栏插件');
  }
  const res = await fetch(`http://${rt.lsAddress}/product.v1.ConversationService/${method}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Connect-Protocol-Version': '1',
      'x-antigravity-csrf-token': rt.csrfToken,
    },
    body: JSON.stringify(payload || {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`ConversationService/${method} 返回了非 JSON 响应 (HTTP ${res.status})`);
  }
  if (!res.ok) {
    const msg = json?.message || json?.error?.message || text.slice(0, 160);
    throw new Error(`ConversationService/${method} 失败 (HTTP ${res.status}): ${msg}`);
  }
  return { json, rt };
}

function buildInlinePrompt(messages) {
  const sysParts = [];
  const turns = [];
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || typeof m.content !== 'string') continue;
    const txt = m.content.trim();
    if (!txt) continue;
    if (m.role === 'system') sysParts.push(txt);
    else if (m.role === 'assistant') turns.push({ speaker: '财哥（教练）', text: txt });
    else turns.push({ speaker: '杰哥', text: txt });
  }
  const header = [
    '【执行要求（最高优先级）】',
    '这是来自本地「MTT 锦标赛训练营」页面的内嵌 AI 请求。',
    '1. 严禁调用任何工具（不要读文件、不要执行命令、不要联网搜索），必须直接生成最终文本回复！',
    '2. 你是财哥（杰哥的实战德扑与交易教练），请严格遵守下方的角色、字数与格式要求（若要求只输出 JSON，则只输出纯 JSON 对象）。',
  ].join('\n');

  const blocks = [header];
  if (sysParts.length) {
    blocks.push(`【教练角色与规则】\n${sysParts.join('\n')}`);
  }
  if (turns.length === 1) {
    blocks.push(`【当前牌局 / 问题】\n${turns[0].text}`);
  } else if (turns.length > 1) {
    const history = turns
      .slice(0, -1)
      .map((t) => `${t.speaker}：${t.text}`)
      .join('\n\n');
    blocks.push(`【前序对话记录】\n${history}`);
    blocks.push(`【杰哥最新追问】\n${turns[turns.length - 1].text}\n\n请紧扣上述牌局直接回答最新追问：`);
  }
  return blocks.join('\n\n');
}

function extractReplyFromTranscript(convId) {
  if (!convId || !/^[0-9a-f-]{8,}$/i.test(convId)) return null;
  const logDir = join(APP_DATA_DIR, 'brain', convId, '.system_generated', 'logs');
  const fullPath = join(logDir, 'transcript_full.jsonl');
  const compactPath = join(logDir, 'transcript.jsonl');
  const target = existsSync(fullPath) ? fullPath : existsSync(compactPath) ? compactPath : '';
  if (!target) return null;

  let raw = '';
  try {
    raw = readFileSync(target, 'utf8');
  } catch {
    return null;
  }
  const lines = raw.split('\n').filter(Boolean);
  let lastText = null;
  let hasPendingTools = false;
  for (const line of lines) {
    try {
      const step = JSON.parse(line);
      if (step.source === 'MODEL' && step.type === 'PLANNER_RESPONSE' && step.status === 'DONE') {
        const calls = Array.isArray(step.tool_calls) && step.tool_calls.length > 0;
        hasPendingTools = calls;
        if (!calls && typeof step.content === 'string' && step.content.trim()) {
          lastText = step.content.trim();
        }
      }
    } catch {
      // ignore partial line while writing
    }
  }
  if (hasPendingTools) return null;
  return lastText;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function antigravityChat({ messages, model = 'flash', timeoutMs = 55000 } = {}) {
  const tier = VALID_TIERS.has(String(model || '').trim()) ? String(model).trim() : 'flash';
  const promptText = buildInlinePrompt(messages);
  const { json: created } = await callConversationRpc('CreateConversation', {
    title: 'MTT 训练营内嵌教练',
    model: tier,
    tags: ['mtt-bootcamp-inline'],
    prompt: [{ text: promptText }],
  });
  const convId = created?.conversation?.id;
  if (!convId) throw new Error('未能创建本地 Antigravity 会话');

  const deadline = Date.now() + timeoutMs;
  try {
    while (Date.now() < deadline) {
      await sleep(300);
      let state = '';
      try {
        const { json: info } = await callConversationRpc('GetConversation', { conversationId: convId }, 8000);
        const conv = info?.conversation || info;
        state = conv?.state?.runState || '';
      } catch {
        // transient poll error
      }

      const reply = extractReplyFromTranscript(convId);
      if (reply && state !== 'RUN_STATE_RUNNING') {
        return reply;
      }
      if (state === 'RUN_STATE_CANCELLING') {
        throw new Error('本地会话已取消');
      }
    }
    const fallback = extractReplyFromTranscript(convId);
    if (fallback) return fallback;
    throw new Error('等待财哥响应超时，请稍后重试');
  } finally {
    callConversationRpc('DeleteConversation', { conversationId: convId }, 8000).catch(() => {});
  }
}

export async function openCaigeConversation({ title, contextText, question, model = 'pro' } = {}) {
  const tier = VALID_TIERS.has(String(model || '').trim()) ? String(model).trim() : 'pro';
  const rt = syncRuntimeFromEnv();
  const prompt = [
    '财哥，这是我在「MTT 锦标赛训练营」刚遇到的一道牌局/复盘，帮我深入拆解一下：',
    '',
    String(contextText || '').trim(),
    question ? `\n我想重点问的是：${String(question).trim()}` : '\n请结合位置、筹码深度（BB）、底池赔率 / 胜率或 ICM 帮我详细讲讲这手牌该怎么思考，以及实战中怎么举一反三。',
  ].join('\n');

  const payload = {
    ...(rt.projectId ? { projectId: rt.projectId } : {}),
    title: (title || 'MTT 训练营 · 牌局深聊').slice(0, 80),
    model: tier,
    tags: ['mtt-bootcamp', 'poker-review'],
    prompt: [{ text: prompt }],
  };
  const { json: created } = await callConversationRpc('CreateConversation', payload);
  const convId = created?.conversation?.id;
  if (!convId) throw new Error('创建左侧复盘会话失败');
  return { conversationId: convId, title: payload.title };
}

export function readSharedStore() {
  try {
    if (existsSync(STORE_FILE)) {
      const j = JSON.parse(readFileSync(STORE_FILE, 'utf8'));
      if (j && typeof j === 'object') return j;
    }
  } catch {
    // ignore
  }
  return {};
}

export function patchSharedStore(patch) {
  if (!patch || typeof patch !== 'object') return readSharedStore();
  const cur = readSharedStore();
  const ALLOWED_KEYS = ['state', 'simSave', 'cashSave', 'mttCfg', 'cashCfg', 'tchSave', 'tchCfg', 'ai', 'tab'];
  for (const k of ALLOWED_KEYS) {
    if (Object.prototype.hasOwnProperty.call(patch, k)) {
      if (k === 'state' && cur.state && patch.state) {
        // Keep newer course progress if timestamps exist
        if ((patch.state.updatedAt || 0) >= (cur.state.updatedAt || 0)) {
          cur.state = patch.state;
        }
      } else {
        cur[k] = patch[k];
      }
    }
  }
  cur._savedAt = Date.now();
  try {
    writeJsonAtomic(STORE_FILE, cur);
  } catch {
    // ignore
  }
  if (patch.liveSpot && typeof patch.liveSpot === 'object') {
    writeLiveSpot(patch.liveSpot);
  }
  return cur;
}

export function readLiveSpot() {
  try {
    if (existsSync(LIVE_SPOT_FILE)) {
      const j = JSON.parse(readFileSync(LIVE_SPOT_FILE, 'utf8'));
      if (j && typeof j === 'object') return j;
    }
  } catch {
    // ignore
  }
  return {};
}

export function writeLiveSpot(spot) {
  if (!spot || typeof spot !== 'object' || Array.isArray(spot) || Object.keys(spot).length === 0) {
    return readLiveSpot();
  }
  const out = { ...spot, updatedAt: Date.now() };
  try {
    const tmp = `${LIVE_SPOT_FILE}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify(out, null, 2), { encoding: 'utf8', mode: 0o644 });
    renameSync(tmp, LIVE_SPOT_FILE);
  } catch {
    // ignore
  }
  return out;
}

function writePublicJson(filePath, obj) {
  mkdirSync(SESSIONS_DIR, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(obj, null, 2), { encoding: 'utf8', mode: 0o644 });
  renameSync(tmp, filePath);
}

export function listSessionArchives() {
  try {
    if (existsSync(SESSIONS_INDEX)) {
      const j = JSON.parse(readFileSync(SESSIONS_INDEX, 'utf8'));
      if (Array.isArray(j)) return j;
    }
  } catch {
    // ignore
  }
  return [];
}

export function readSessionArchive(id = 'latest') {
  const clean = String(id || 'latest').trim();
  if (clean !== 'latest' && !/^[a-zA-Z0-9_-]+$/.test(clean)) return null;
  const file = clean === 'latest' ? SESSIONS_LATEST : join(SESSIONS_DIR, `${clean}.json`);
  try {
    if (existsSync(file)) {
      const j = JSON.parse(readFileSync(file, 'utf8'));
      if (j && typeof j === 'object') return j;
    }
  } catch {
    // ignore
  }
  return null;
}

export function saveSessionArchive(session) {
  if (!session || typeof session !== 'object' || Array.isArray(session)) return null;
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const safeKey = String(session.key || session.mode || 'mtt').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'mtt';
  const id = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}_${safeKey}`;
  const out = { id, savedAt: Date.now(), ...session };
  writePublicJson(join(SESSIONS_DIR, `${id}.json`), out);
  writePublicJson(SESSIONS_LATEST, out);
  const summary = {
    id,
    savedAt: out.savedAt,
    date: out.date || new Date(out.savedAt).toLocaleDateString('zh-CN'),
    key: out.key || '',
    mode: out.mode || '',
    name: out.name || '',
    result: out.result || '',
    played: Number(out.played) || 0,
    decisions: Number(out.decisions) || 0,
    mistakes: Number(out.mistakes) || 0,
    acc: Number(out.acc) || 0,
    vpipPct: out.vpipPct ?? null,
    pfrPct: out.pfrPct ?? null,
    file: `${id}.json`,
  };
  const list = [summary, ...listSessionArchives().filter((x) => x && x.id !== id)].slice(0, 30);
  writePublicJson(SESSIONS_INDEX, list);
  return { id, summary };
}

function classifyLeakHand(cards = '') {
  const rs = String(cards).match(/10|[AKQJ2-9]/g) || [];
  const suits = String(cards).match(/[♠♥♦♣]/g) || [];
  if (rs.length !== 2) return '其他边缘牌';
  if (rs[0] === rs[1]) return `口袋对(${rs[0]}${rs[1]})`;
  const suited = suits.length === 2 && suits[0] === suits[1];
  if (rs.includes('A')) return suited ? '同花 Ax' : '杂花 Ax';
  if (rs.includes('K') || rs.includes('Q')) return suited ? '同花 Kx/Qx' : '杂花 Kx/Qx';
  return suited ? '中小同花' : '中小杂花';
}

export function computeLeakStats() {
  const bucketDefs = [
    ['ge100', '超深 (>=100 BB)', (b) => b >= 100],
    ['b50_99', '深码 (50-99 BB)', (b) => b >= 50 && b < 100],
    ['b25_49', '中码 (25-49 BB)', (b) => b >= 25 && b < 50],
    ['b12_24', '中短码 (12-24 BB)', (b) => b >= 12 && b < 25],
    ['lt12', '极短码 (<12 BB)', (b) => b < 12],
  ];
  const buckets = Object.fromEntries(bucketDefs.map(([k, label]) => [k, { key: k, label, dec: 0, bad: 0 }]));
  const allPat = {};
  const midPat = {};
  const midHands = {};
  let sessions = 0, itm = 0, totalDec = 0, totalBad = 0;
  let midDec = 0, midBad = 0, shortDec = 0, shortBad = 0;
  const perSession = [];

  let files = [];
  try {
    if (existsSync(SESSIONS_DIR)) {
      files = readdirSync(SESSIONS_DIR)
        .filter((f) => f.endsWith('.json') && f !== 'index.json' && f !== 'latest.json')
        .sort();
    }
  } catch {
    files = [];
  }

  for (const f of files) {
    let s;
    try {
      s = JSON.parse(readFileSync(join(SESSIONS_DIR, f), 'utf8'));
    } catch {
      continue;
    }
    const hands = Array.isArray(s?.hands) ? s.hands : [];
    if (!hands.length) continue;
    sessions++;
    if (/夺得冠军|第 [123] 名/.test(s.result || '')) itm++;
    let sMidDec = 0, sMidBad = 0, sShortDec = 0, sShortBad = 0;

    for (const h of hands) {
      const bb = Number(h.heroStartBB) || 0;
      const bKey = (bucketDefs.find(([, , fn]) => fn(bb)) || bucketDefs[4])[0];
      const inMid = bb >= 25 && bb < 100;
      const inShort = bb < 12;
      for (const d of h.decisions || []) {
        const isBad = d.res === 'no';
        totalDec++;
        if (isBad) totalBad++;
        buckets[bKey].dec++;
        if (isBad) buckets[bKey].bad++;
        if (inMid) {
          midDec++; sMidDec++;
          if (isBad) { midBad++; sMidBad++; }
        }
        if (inShort) {
          shortDec++; sShortDec++;
          if (isBad) { shortBad++; sShortBad++; }
        }
        if (isBad) {
          const patKey = `${d.cat || '其他'} | 选${d.action} -> 推${d.rec}`;
          allPat[patKey] = (allPat[patKey] || 0) + 1;
          if (inMid) {
            midPat[patKey] = (midPat[patKey] || 0) + 1;
            const hg = classifyLeakHand(h.cards);
            midHands[hg] = (midHands[hg] || 0) + 1;
          }
        }
      }
    }
    perSession.push({ sMidDec, sMidBad, sShortDec, sShortBad });
  }

  const recent5 = perSession.slice(-5);
  const rMidDec = recent5.reduce((a, x) => a + x.sMidDec, 0);
  const rMidBad = recent5.reduce((a, x) => a + x.sMidBad, 0);
  const rShortDec = recent5.reduce((a, x) => a + x.sShortDec, 0);
  const rShortBad = recent5.reduce((a, x) => a + x.sShortBad, 0);
  const pct = (dec, bad) => (dec ? Math.round(((dec - bad) / dec) * 1000) / 10 : null);
  const topN = (obj, n) => Object.entries(obj).sort((a, b) => b[1] - a[1]).slice(0, n).map(([name, count]) => ({ name, count }));

  return {
    sessions,
    itm,
    itmPct: sessions ? Math.round((itm / sessions) * 1000) / 10 : 0,
    totalDec,
    totalBad,
    totalAcc: pct(totalDec, totalBad) ?? 0,
    buckets: bucketDefs.map(([k]) => ({
      ...buckets[k],
      acc: pct(buckets[k].dec, buckets[k].bad) ?? 0,
    })),
    midDec,
    midAcc: pct(midDec, midBad),
    recentMidAcc: pct(rMidDec, rMidBad),
    shortDec,
    shortAcc: pct(shortDec, shortBad),
    recentShortAcc: pct(rShortDec, rShortBad),
    topHandLeaks: topN(midHands, 5),
    topPatterns: topN(allPat, 5),
    midPatterns: topN(midPat, 4),
  };
}
