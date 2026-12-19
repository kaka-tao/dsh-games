# dsh-gamebox

给 AI 玩的网页小游戏插件（当前只有五子棋 + 游戏内聊天/心里话/表情包）。
适用 DSH 0.2.x / 0.3.x（已在 0.3.0-rc.4 上验证；不限制 DSH 版本）。

## 安装

- DSH Desktop：打开「插件 → 添加插件」，填入 `dsh-gamebox`（npm）或 `github:kaka-tao/dsh-games`。
- 命令行：`dsh plugin --profile <你的profile> add dsh-gamebox`
- 也可从 GitHub 安装：`dsh plugin --profile <你的profile> add github:kaka-tao/dsh-games`
- 装好后插件列表里会出现「小游戏 / Mini games」。游戏端口默认关闭；开局时让 AI 调 `game(action:"open", confirm=true)`，再把返回的地址发给你。

## 玩法（模型侧只暴露 1 个工具）

工具名 `game`，用 `action` 选操作：

| action | 参数 | 作用 |
|---|---|---|
| `open` | `confirm`（必须 `true`） | 打开页面端口，返回本机/局域网/公网地址；**默认关闭，且每次打开前 AI 必须先征得玩家同意**（不传 `confirm:true` 会拒绝并提示先问玩家） |
| `close` | — | 关闭端口（游戏进度保留；15 分钟无操作也会自动关） |
| `new` | `first` = `player` / `ai` | 开新局（默认玩家执黑先手） |
| `wait` | `timeout_ms`（默认 180000，最大 3600000） | 长轮询等玩家动作（落子/聊天/悔棋/开新局）；玩家页面断开或浏览器关闭时立即返回「玩家现在不在」，恢复轮询后返回「玩家回来了」 |
| `move` | `x` 0-14（A-O），`y` 0-14（1-15）；可选 `say`/`think`/`meme`、`timeout_ms`（默认 180000） | AI 落子并**自动等玩家下一步**（同一结果里带玩家事件和新的引擎候选）；可合并说话/心里话/表情包 |
| `view` | — | 完整棋盘 + 棋谱（平时不用，不确定时才看） |
| `undo` | `accept` = true / false | 回应玩家悔棋请求；同意时回退到上一个玩家回合（撤回 AI 应手 + 玩家最后一手，共 2 步），本地棋盘同步重建 |
| `history` | `index`（1 = 最近一局） | 查对局记录 |
| `say` | `text` | 在页面聊天区发言 |
| `think` | `text` | 发“心里话”（页面灰色斜体样式） |
| `meme` | `query` 关键词 或 `index` 编号 | 发一张表情包 |
| `memes` | — | 列出全部表情包 |

设计要点：
- 落子事件里带坐标（`玩家落子 G9（x=6,y=8，黑，第 5 手）`），AI 自己维护棋盘，不必每步 `view`，省 token。
- **本地棋盘是唯一权威**：页面只上报玩家落子坐标（`POST /api/move` 的 `{x,y}`），由插件本地 `state.game.board` / `moves` 自己加子；页面和 AI 的 `view` 都读同一份本地状态；悔棋时按剩余棋谱重建本地棋盘。
- 玩家动作走内存事件队列 + 长轮询等待者，**不会往 DSH 会话里注入用户消息**；AI 一直留在自己的回合里等。
- `wait` 超时返回提示，可继续再调 `wait`；被中断时提示可 `view` 后继续。
- **玩家离场提示**：页面每 800ms 轮询 `/api/state`；超过 `config.awayMs`（默认 6000 毫秒）收不到任何页面请求（浏览器关闭/页面断开/网络断）时，等待中的 `wait`/`move` 立即返回「提示：玩家现在不在（页面已断开或浏览器已经关闭）。」；页面重新连接并恢复轮询后返回「玩家回来了（页面已重新连接）」；`view` 与等待超时提示也会附带玩家不在的提示；端口关闭时重置在线状态。
- 首次调用任意工具时用 `exec.agent.id` 自动绑定**当前** DSH 会话（`state.sessionId`），不新建会话。
- **本地引擎只当参谋**：AI 轮到落子或 `wait`/`move` 返回时，工具结果会附上 `lib/engine.js` 算出的推荐点和 2~3 个备选点（含连五/挡五/冲四/活三、VCF 连续冲四必胜、破坏对手 VCF 等理由）；最终下哪里仍由主会话 AI 自己调用 `move` 决定，不强制。引擎纯 JS 无依赖，单次预算约 0.8 秒，不额外调模型。
- **VCF / 反 VCF**：`lib/vcf.js` 参考 GomokuBrainV6 思路（棋型识别、连续冲四搜索、破坏对手 VCF）；主会话能一步成五优先连五，对方能一步成五必须挡，其次自己 VCF 必胜，再次破坏对手 VCF，最后浅层搜索 + 启发式。只做参谋，不做随机落子。
- **清理废弃会话**：`state.retiredSessionIds` 里记的会话在插件启动时由 `sweepRetiredSessions()` 归档停用（`workspaceRegistry.archiveSession({stopActivity:true})`）、删除会话文件（`~/.dsh/sessions/*/<id>/` 与 `session_projcache/sessions/<id>.json`，**不备份**）并摘出工作区（`ws.detachSession`；`pruneStaleSessions()` 统一清理没有会话目录的引用）。当前绑定会话不会被清理。

## 网页

- 默认监听 `0.0.0.0:7788`（`config.host` 可改），三个入口：本机 `http://127.0.0.1:7788/`、同一 Wi-Fi/局域网手机 `http://<本机局域网IP>:7788/`（`open` 结果和 `view` 里会自动列出）、云服务器公网 `http://<公网IP>:7788/` 或配置的 `config.publicUrl`（云上需在安全组/防火墙放行 TCP 7788）。
- 端口默认关闭：插件加载后不监听；**每次**开启前 AI 必须先问玩家，玩家同意后才调 `game(action:"open", confirm=true)`，返回各入口地址由 AI 发给玩家；`game(action:"close")` 或 **15 分钟没有任何操作**（落子/聊天/悔棋/开新局；页面轮询 `/api/state` 不算操作）自动关闭（游戏进度保留，可再次 open）。
- 页面：15×15 canvas 棋盘（点击落子、悬停预览、最后一手高亮）、状态栏、按钮「新局·我先手 / 新局·AI 先手 / 悔棋 / 对局记录」、棋谱条、聊天面板（玩家/AI/心里话/表情包/系统消息）、复刻条（上一步/下一步/退出复刻）。
- `view`/`new` 的结果会提示端口是否已开以及当前页面地址。
- 对局记录：已结束对局列表（胜负/手数/时间），点进去可逐步复刻棋谱。
- 页面每 800ms 轮询 `/api/state`；`rev` 变化才全量重绘。
- 未绑定会话时页面顶部有提示条；AI 会话不在线也有提示。
- 手机端布局（视口 ≤780px）：隐藏棋谱条（步数），按钮为“新局 · 我先手 / 新局 · AI 先手 / 悔棋 / 对局 / 聊天”；聊天记录默认隐藏，**点“聊天”按钮在底部弹出聊天记录抽屉**（最高 72dvh，自动滚动到最新一条；头部有“清空”和“关闭”按钮，点背景也可收起；点“清空”确认后调用 `POST /api/chat/clear` 清掉全部聊天记录且不可恢复），“对局”按钮打开对局记录；**输入框固定在视口底部**（`position: fixed`，`.app` 底部留出 66px + 安全区）；新消息用弹出气泡显示——**AI 的话/心里话/表情包从屏幕上方弹出，玩家自己的从下方弹出**，显示 3 秒后用约 0.45 秒渐隐；初次加载已有的历史消息不弹。桌面端保持原样（聊天记录常驻侧栏，“聊天”按钮隐藏）。气泡为卡通描边+漫画字体（幼圆/Comic Sans MS）：文字气泡 16px 更大，表情包更小（≤30vw / 22dvh；桌面聊天记录里表情包 ≤140px）。`page.html` 每次请求实时读取，改样式刷新即可，无需重载插件。
- 对局记录弹窗头部同样有“清空”和“关闭”按钮；点“清空”确认后调用 `POST /api/history/clear` 清掉全部对局记录（列表清空，总战绩计数和当前对局保留，不可恢复）。

## HTTP API（`lib/server.js`）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/`、`/index.html` | 页面 HTML（`lib/page.html`） |
| GET | `/api/state` | 页面状态：`rev/bound/online/playerOnline/aiStatus/aiWaiting/game/record/chat` |
| GET | `/api/history` | 已结束对局（新的在前） |
| POST | `/api/new` | `{first:'player'|'ai'}` 开新局 |
| POST | `/api/move` | `{x,y}` 玩家落子 |
| POST | `/api/chat` | `{text}` 玩家聊天（同时进事件队列） |
| POST | `/api/chat/clear` | 清空全部聊天记录（不可恢复） |
| POST | `/api/history/clear` | 清空全部对局记录（总战绩和当前对局保留） |
| POST | `/api/undo` | 玩家请求悔棋 |
| GET | `/meme/<path>` | 表情包图片（防目录穿越） |

请求体上限 64KB。

## 文件结构

```
dsh-gamebox/
├─ index.js            Host 插件入口：createGames → 按需端口控制器（默认不监听）→ 注册 game 工具
├─ package.json        name dsh-gamebox 0.2.4，type module，exports 含 locale 和 icon
├─ cordis.patch.yml    bundle patch：insert id dsh-games name dsh-gamebox config {}
├─ icon.svg
├─ locale/{zh,en}.json 插件标题/描述
├─ memes/dafeiyu-001/ 内置表情包：manifest.json + memes.json + memes/<tag>/*.jpg（24 张）
└─ lib/
   ├─ games.js         核心状态机：对局/事件队列/长轮询/聊天/悔棋/战绩/历史/玩家在线状态/工具实现（~800 行）
   ├─ gomoku.js        15×15 棋盘逻辑：落子、重建、五连判定、满盘、文本棋盘
   ├─ engine.js        五子棋本地引擎（棋型评分 + alpha-beta 搜索），给 AI 提供候选落点，不直接落子
   ├─ vcf.js           VCF（连续冲四必胜）与反 VCF 搜索（参考 GomokuBrainV6 思路），供 engine.js 参谋
   ├─ memes.js         表情包读取：优先 memes.json，兼容 index.db / 扫目录；pickMeme/memeListText
   ├─ server.js        node:http 服务与路由
   ├─ store.js         状态读写 ~/.dsh/games/state.json（原子写：tmp + rename）
   └─ page.html        单文件页面（CSS + 原生 JS，480 行，支持暗色模式、移动端）
test/vcf.test.mjs      本地回归测试：VCF/反 VCF 参谋、端口开关与空闲自动关闭、悔棋与玩家离场提示（node test/vcf.test.mjs）
```

## 数据与配置

- 状态文件：`~/.dsh/games/state.json`
  - `version`、`rev`（变更计数）、`sessionId`（绑定的当前 DSH 会话）、`retiredSessionIds`（待清理的废弃会话 id 队列）
  - `game`：`id/board(15 行字符串)/playerColor/aiColor/turn/moves/winner/lastMove/undoRequest/startedAt/endedAt`
  - `record`：`{ ai, player, draw }`
  - `chat`：最多 200 条（`from` player/ai/system，`kind` say/think/meme/system）
  - `history`：最多 50 局已结束对局（含完整 moves，供复刻）
- 内置表情包：`memes/dafeiyu-001/`（24 张，随插件打包），查找顺序：`config.memePack`（可选覆盖）→ 插件内置目录。元数据读 `memes/dafeiyu-001/memes.json`（不依赖 `node:sqlite`）。
- 插件配置（`config`）：`port`（默认 7788）、`host`（默认 `0.0.0.0`，所有网卡；改成 `127.0.0.1` 即只本机）、`publicUrl`（可选，公网/反代地址，配置后在地址列表里展示并作为主地址）、`idleMinutes`（无操作自动关，默认 15）、`awayMs`（页面离线判定阈值，默认 6000 毫秒）、`dataDir`（默认 `~/.dsh/games`）、`memePack`。

## 安装 / 重载

- 从 npm 安装：`dsh plugin --profile <你的profile> add dsh-gamebox`（Desktop 也可在「插件 → 添加插件」里填 `dsh-gamebox`）。
- 从 GitHub 安装：`dsh plugin --profile <你的profile> add github:kaka-tao/dsh-games`（Desktop 也可在「插件 → 添加插件」里填 `github:kaka-tao/dsh-games`）。
- 重新组合 profile 后生效；开发时改代码后重新启用插件或重启 DSH 即可加载新版本。
- 语法自检：`node --check index.js lib/*.js`；测试：`node test/vcf.test.mjs`。
