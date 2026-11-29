// Syncs ./plugin/* into ~/.gemini/config/plugins/mtt-bootcamp/ and caches current Antigravity runtime env.
import { chmodSync, cpSync, existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncRuntimeFromEnv } from './ag-bridge.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const SRC = join(ROOT, 'plugin');
const DEST = join(homedir(), '.gemini', 'config', 'plugins', 'mtt-bootcamp');

mkdirSync(DEST, { recursive: true });
cpSync(SRC, DEST, { recursive: true, force: true });

const hookSh = join(DEST, 'scripts', 'sync-runtime.sh');
if (existsSync(hookSh)) {
  try { chmodSync(hookSh, 0o755); } catch {}
}

const rt = syncRuntimeFromEnv();
console.log(`插件已同步至: ${DEST}`);
console.log(`本地财哥通道状态: ${rt.lsAddress ? `已就绪 (${rt.lsAddress})` : '等待 Antigravity 会话激活'}`);
