---
name: mtt-bootcamp
description: 打开 MTT 锦标赛训练营右侧栏面板或启动本地网页服务，配合财哥进行德州扑克 MTT / 6 人桌现金局实战训练与牌局复盘。
---

# MTT 锦标赛训练营（双通道）

当用户提到「打开 MTT 训练营」「打两把德扑」「启动 mtt 项目」或询问训练营入口时：

1. **右侧栏原生面板入口**：
   直接向用户输出可点击的右侧栏胶囊链接：
   `[MTT 训练营](sidecar://mtt-bootcamp/arena/)`
2. **独立浏览器网页入口（`http://127.0.0.1:8787`）**：
   先刷新本地运行凭证并后台启动 `/Users/jack/work/mtt-bootcamp/server.mjs`：
   ```bash
   export PATH="/Users/jack/.nvm/versions/node/v22.22.0/bin:$PATH"
   node /Users/jack/work/mtt-bootcamp/server.mjs
   ```
   两种入口共用 `/Users/jack/work/mtt-bootcamp/index.html` 与 `~/.gemini/antigravity/mtt-bootcamp/store.json` 进度存档，默认免 Key 直连本地财哥（Antigravity）。
