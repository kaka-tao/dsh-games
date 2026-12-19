# dsh-gamebox 维护与发布笔记

> 给维护者自己看的速查/流水账，用户文档见 [README.md](README.md)。  
> 最后更新：2026-12-19（0.2.4 发布后）。

## 关键链接

- GitHub 仓库：https://github.com/kaka-tao/dsh-games
- npm 包：https://www.npmjs.com/package/dsh-gamebox
- 插件市场仓库：https://github.com/awesome-dsh-plugin/awesome-dsh-plugin
- 插件市场 PR：https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/24517
  - 状态：OPEN（2026-12-19）
  - 新增文件：`data/plugins/kaka-tao__dsh-games.yml`
- npm staged publishing 说明：https://docs.npmjs.com/staged-publishing
- 本机源码：`C:\Users\12252\Desktop\dsh\dsh-games`
- 本机 DSH profile 插件记录：`C:\Users\12252\.dsh\profiles\desktop\package.json`
- 本机游戏数据：`C:\Users\12252\.dsh\games\state.json`
- 本机 DSH 网页：`http://127.0.0.1:8972`（游戏端口 `config.port` 默认 7788，默认关闭、按需开启、0.0.0.0、15 分钟无操作自动关）

## 名字对照

- npm 包名：`dsh-gamebox`（`dsh-games` 这个 npm 名字已被别人的占位包占用 0.0.2，别用）
- GitHub 仓库：`kaka-tao/dsh-games`
- DSH 插件行 id（`cordis.patch.yml` 的 `insert id`）：仍是 `dsh-games`
- `cordis.patch.yml` 的 `name` 必须写 npm 包名 `dsh-gamebox`（DSH 按这个模块名去 `node_modules` 解析；写成 `dsh-games` 会报 `cannot find package 'dsh-games'`）
- GitHub 账号：`kaka-tao`
- npm 账号：`tao_kaka`
- npm 登录保存在本机 `C:\Users\12252\.npmrc`（2026-12-19 11:05 更新）。不要把密码、Token、OTP 写进文件或发到聊天里。

## 版本记录

| 版本 | 位置 | 内容 |
|---|---|---|
| 0.2.0 | GitHub | 初始发布五子棋游戏插件 |
| 0.2.1 | GitHub | 放宽 DSH 版本限制；云服务器当前装的就是这个本地/Git 版 |
| 0.2.1（同版本） | GitHub | 删除 README「已知问题」段；因为没升版本号，不会触发 npm 版本更新 |
| 0.2.2 | npm + GitHub | 改名 `dsh-gamebox`；README 标题/安装命令同步；npm `latest` |
| 0.2.3 | npm + GitHub | 修 `cordis.patch.yml`：`name` 改为 `dsh-gamebox`（`id` 仍 `dsh-games`），解决装完后日志报 `cannot find package 'dsh-games'` |
| 0.2.4 | GitHub + npm（待发布） | 修悔棋同意时 `rebuildBoard` 死循环（遍历 moves 又 push → 堆 OOM → DSH host exit 134 重启）；悔棋回退到上一个玩家回合（2 步）并重建本地棋盘；`wait`/`move` 默认等待超时 300000→180000（3 分钟）；新增玩家离场提示（页面断开/浏览器关闭 → AI 收到「玩家现在不在」，重连返回「玩家回来了」）；补回归测试（50 项） |

## 发布前检查

```powershell
cd C:\Users\12252\Desktop\dsh\dsh-games
node --check index.js lib/*.js
node test/vcf.test.mjs
```

- 改功能后同步更新用户可见的 README；维护记录只写本文件。
- **必须递增 `package.json` 的 `version`**（npm 版本不可复用；DSH 靠 npm 新版本检测更新）。
- 本文件不在 `package.json` 的 `files` 列表里，因此不会被打进 npm 包，只留在 GitHub 仓库。

## 发布步骤

### 1. 本地提交

```powershell
cd C:\Users\12252\Desktop\dsh\dsh-games
# 改 version 后
git add -A
git commit -m "Release x.y.z"
```

### 2. 更新 GitHub main

- 优先直接 `git push origin main`。
- 本机直连 GitHub HTTPS 经常失败（`OpenSSL SSL_read: Connection was reset, errno 10054` 或 `Failed to connect to github.com port 443: Timed out`），但 `gh api repos/kaka-tao/dsh-games/...` 可用。失败时走 GitHub Git Data API：
  1. `POST /repos/kaka-tao/dsh-games/git/trees`：用 `base_tree` 指向远端当前 tree，把改动文件的内容放进 `tree` 条目，得到新 tree sha。
  2. `POST /repos/kaka-tao/dsh-games/git/commits`：填 `tree`、`parents`（远端 main sha）、`author`/`committer`、`message`。
  3. `PATCH /repos/kaka-tao/dsh-games/git/refs/heads/main`：把 `sha` 设为新 commit，`force: false`。
- **API 坑**：创建 tree 的 `content` 字段要传**原始 UTF-8 字符串**，不是 base64；用 PowerShell 管道 `Get-Content | gh` 会把中文转码写坏，先把 JSON 写成 UTF-8 文件，再 `gh api ... --input "file.json"`。
- 当前本机分支和远端 main 提交历史不一致（远端 0.2.2 提交 `279e3a3677342c076c6cc1a8b1e511d774ce6266` 是 API 建的；本地 `d61b03a`，二者 tree 同为 `c9a17713c32c451ac0196123d4c2ba86ecd32572`）。下次 push 前先核对；必要时以远端树为基准重建本地提交，别直接强推覆盖。

### 3. 发布 npm

必须由账号本人在交互式终端完成 2FA：

```powershell
cd C:\Users\12252\Desktop\dsh\dsh-games
npm login          # 账号 tao_kaka；已登录可跳过
npm publish --access public
```

- 非交互终端（包括 agent 的 pwsh）执行 publish 会报 `EOTP`，要在用户自己的 PowerShell 窗口里跑并按浏览器提示完成验证。
- npm 11 对新包首次发布会先创建一个占位版本 `0.0.0-stage`，真实版本约 1–2 分钟后才出现在 registry；CLI 显示 `Your package is being processed and may take a few minutes to become available.` 属正常。
- 验证：

```powershell
npm view dsh-gamebox version dist-tags --json
npm view dsh-gamebox@0.2.2 dist.tarball --json
```

### 4. 插件市场 PR

- PR：https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/24517
- 文件：`data/plugins/kaka-tao__dsh-games.yml`
- `url` 指向 GitHub 仓库；`name` 是 `kaka-tao/dsh-games`；`category` 是 `fun`；有 `description.en`、`description.zh`、`icon`。
- 如果市场要求同步 npm 包名或改了描述/图标/仓库，直接更新 PR 里的 YAML。

### 5. 云服务器和本机切换到 npm 版

- 云服务器当前装的是 0.2.1 本地/Git 版：
  1. 在 DSH 插件列表里卸载/移除旧的 `dsh-games`；
  2. 添加插件，填 `dsh-gamebox`（或 `dsh plugin --profile <你的profile> add dsh-gamebox`）；
  3. 重新加载 profile 或重启 DSH；详情页应显示 `0.2.3` 并出现「版本」检查区块。
- 以后发布新版本只要递增版本号并 `npm publish`，云服务器的 npm 安装版就能检测到更新。
- 本机 desktop profile 目前是 `link:C:/Users/12252/Desktop/dsh/dsh-games`，没有更新检查；要在本机也检测更新，同样切换到 npm 版的 `dsh-gamebox`。
- 版本检查只对 npm 注册表安装来源生效；本地目录、压缩包、link 安装都没有；Git 安装只有索引/commit 层面的更新提示。

## 容易踩的坑

- `dsh-games` 这个 npm 包名不能用（被别人占了 0.0.2）；GitHub 仓库名仍叫 `dsh-games` 是故意的。
- `cordis.patch.yml` 的 `name` 是插件包说明符，必须等于 `package.json` 的 `name`（`dsh-gamebox`）；`id: dsh-games` 只是插件行 id，两者别混。本机 link 安装若把依赖键写成 `dsh-games` 会掩盖这个问题（本地能跑、npm 版报错），本机也应按 `dsh-gamebox` 安装/链接。
- 改了 README/代码但没递增 `version`：npm 不会出现新版本，DSH 也会一直显示旧版本号（0.2.1 那次 README 清理就是这种情况）。
- 首次发布的 `0.0.0-stage` 是 npm staged publishing 占位版本，不是真实包内容，不要删。
- 不要向任何人索要或发送 npm 密码、Token、一次性验证码；登录只在本机终端 `npm login` 完成。
- 游戏页面默认端口关闭，用 `game(action:"open", confirm=true)` 临时打开；15 分钟无人操作自动关闭。
- `gomoku.js` 的 `rebuildBoard` 不能用 `placeStone` 重画棋盘：`placeStone` 会 `game.moves.push`，遍历 `game.moves` 时又 push → 无限循环 → 堆涨到 3–4GB OOM → DSH host `exited with 134`（0.2.3 同意悔棋就崩的原因）；重建棋盘用只写棋盘的 `writeStone`。
