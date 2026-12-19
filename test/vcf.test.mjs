// 本地回归测试：VCF/反 VCF 参谋、按需端口开关与空闲自动关闭。
// 运行：node test/vcf.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { analyzePosition, engineBrief } from '../lib/engine.js';
import { vcfSearchFlat, findVcfDisruptFlat } from '../lib/vcf.js';
import { createGames } from '../lib/games.js';
import { createServerController } from '../lib/server.js';
import { createTools } from '../lib/tools.js';

const N = 15;
function makeBoard(black = [], white = []) {
  const rows = Array.from({ length: N }, () => Array(N).fill('.'));
  for (const [x, y] of black) rows[y][x] = 'X';
  for (const [x, y] of white) rows[y][x] = 'O';
  return rows.map((r) => r.join(''));
}
const hasPoint = (points, x, y) => points.some((p) => p.x === x && p.y === y);
let passed = 0;
function ok(name, cond, extra = '') {
  assert.ok(cond, `${name} ${extra}`);
  passed++;
  console.log(`PASS ${name}${extra ? ' — ' + extra : ''}`);
}

// 1) 双冲四（Q=(7,7)）：黑下 (7,7) 同时造横向 (9,7) 与纵向 (7,9) 两个赢点 → VCF 一步必胜
{
  const flat = makeBoard(
    [[5, 7], [6, 7], [8, 7], [7, 5], [7, 6], [7, 8]],
    [[4, 7], [7, 4]],
  ).join('');
  const res = vcfSearchFlat(flat, 'X', { maxDepth: 15, timeMs: 1500 });
  ok('vcf: 双冲四点被找到', Array.isArray(res.seq) && res.seq.length > 0, JSON.stringify(res.seq));
  ok('vcf: 首选 (7,7)', res.seq && res.seq[0][0] === 7 && res.seq[0][1] === 7, JSON.stringify(res.seq));

  const ai = analyzePosition(makeBoard(
    [[5, 7], [6, 7], [8, 7], [7, 5], [7, 6], [7, 8]],
    [[4, 7], [7, 4]],
  ), 'black', { timeMs: 1500 });
  ok('engine: mode=vcf', ai.mode === 'vcf', JSON.stringify({ mode: ai.mode, best: ai.best }));
  ok('engine: 推荐 (7,7)', ai.best.x === 7 && ai.best.y === 7);
  const brief = engineBrief(makeBoard(
    [[5, 5], [6, 5], [7, 5]],
    [[0, 0], [1, 1]],
  ), 'black', { timeMs: 1000 });
  ok('engineBrief: 含引擎提示', brief.includes('【引擎提示】'), brief.slice(0, 80));

  const dis = findVcfDisruptFlat(flat, 'X', 'O', { maxDepth: 12, timeMs: 1500, testMs: 300, totalMs: 2000 });
  ok('anti-vcf: 发现对手 VCF', dis.foundOppVcf === true);
  ok('anti-vcf: (7,7) 可破坏', hasPoint(dis.points, 7, 7), JSON.stringify(dis.points));

  const def = analyzePosition(makeBoard(
    [[5, 7], [6, 7], [8, 7], [7, 5], [7, 6], [7, 8]],
    [[4, 7], [7, 4]],
  ), 'white', { timeMs: 1800 });
  ok('engine: 对手 VCF 时 mode=vcf-def', def.mode === 'vcf-def', JSON.stringify({ mode: def.mode, best: def.best, ms: def.ms }));
  ok('engine: 破坏点 (7,7)', def.best.x === 7 && def.best.y === 7);
}

// 2) 黑双活三类似局面：横 y=7、纵 y=6 各三连（白子不得有一步成五，否则先被白杀）
{
  const flat = makeBoard(
    [[5, 7], [6, 7], [7, 7], [5, 6], [6, 6], [7, 6]],
    [[0, 0], [0, 1], [14, 14]],
  ).join('');
  const res = vcfSearchFlat(flat, 'X', { maxDepth: 15, timeMs: 1500 });
  ok('vcf-simple: 找到必胜序列', Array.isArray(res.seq) && res.seq.length > 0, JSON.stringify(res.seq));
  const ai = analyzePosition(makeBoard(
    [[5, 7], [6, 7], [7, 7], [5, 6], [6, 6], [7, 6]],
    [[0, 0], [0, 1], [14, 14]],
  ), 'black', { timeMs: 1200 });
  ok('vcf-simple: engine mode=vcf', ai.mode === 'vcf', JSON.stringify({ mode: ai.mode, best: ai.best, ms: ai.ms }));
}

// 3) 能直接连五：仍由 P1 五连优先
{
  const flat = makeBoard([[5, 7], [6, 7], [7, 7], [8, 7]], [[0, 0], [1, 1]]).join('');
  const ai = analyzePosition(makeBoard([[5, 7], [6, 7], [7, 7], [8, 7]], [[0, 0], [1, 1]]), 'black', { timeMs: 800 });
  ok('win: mode=win', ai.mode === 'win', JSON.stringify(ai.best));
  ok('win: 点在 (4,7)/(9,7)', (ai.best.x === 4 || ai.best.x === 9) && ai.best.y === 7);
  ok('vcf: 直接成五也能被搜索', vcfSearchFlat(flat, 'X', { timeMs: 500 }).seq !== null);
}

// 4) 端口按需开关：默认 0.0.0.0（本机/局域网/公网可配）、每次 open 需 confirm、空闲自动关、轮询不算操作
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-games-test-'));
  const port = 7799;
  const games = createGames({ ctx: {}, config: { dataDir: tmp, port } });
  const local = `http://127.0.0.1:${port}/`;
  const publicUrl = `https://games.example.test/gomoku/`;
  const ctl = createServerController(games, { port, host: '0.0.0.0', publicUrl, idleMs: 500, log: () => {} });
  games.attachServer(ctl);
  try {
    ok('port: 初始关闭', ctl.status().open === false);
    ok('port: 默认监听所有网卡', ctl.status().host === '0.0.0.0', ctl.status().host);
    const addrs = ctl.status().addresses;
    ok('port: 地址含本机+公网', addrs.some((a) => a.kind === 'local' && a.url === local) && addrs.some((a) => a.kind === 'public' && a.url === publicUrl), JSON.stringify(addrs));
    ok('port: 主地址优先公网', ctl.status().url === publicUrl, ctl.status().url);
    let failed = false;
    try { await fetch(local + 'api/state', { signal: AbortSignal.timeout(400) }); } catch { failed = true; }
    ok('port: 关闭时连不上', failed);

    const gated = await games.toolGame({ action: 'open' });
    ok('tool: 未确认不打开端口', ctl.status().open === false && gated.includes('必须先征得玩家同意'), gated.slice(0, 60));

    const openedTool = await games.toolGame({ action: 'open', confirm: true });
    ok('tool: confirm=true 打开端口', openedTool.includes('页面已打开') && ctl.status().open === true, openedTool.slice(0, 80));
    const opened = await ctl.open();
    ok('port: open 成功', opened.ok === true, JSON.stringify(opened));
    const resp = await fetch(local + 'api/state');
    ok('port: 打开后可访问 /api/state', resp.ok === true);
    const state = await resp.json();
    ok('port: 状态 JSON 正常', 'rev' in state && 'game' in state);

    const hint = await games.toolGame({ action: 'view' });
    ok('tool: view 提示端口已打开', hint.includes('页面已打开'), hint.slice(0, 80));

    await new Promise((r2) => setTimeout(r2, 300));
    const resp2 = await fetch(local + 'api/state');
    ok('port: 轮询仍可访问', resp2.ok === true && ctl.status().open === true, Date.now().toString());
    await new Promise((r2) => setTimeout(r2, 300));
    ok('port: 只轮询（不算操作）空闲 500ms 后自动关闭', ctl.status().open === false);
    let failed2 = false;
    try { await fetch(local + 'api/state', { signal: AbortSignal.timeout(400) }); } catch { failed2 = true; }
    ok('port: 自动关闭后连不上', failed2);

    const reopened = await ctl.open();
    ok('port: 可再次 open', reopened.ok === true && ctl.status().open === true);
    await new Promise((r2) => setTimeout(r2, 250));
    await games.toolGame({ action: 'say', text: 'hi' });
    await new Promise((r2) => setTimeout(r2, 250));
    ok('port: 有操作（聊天）会重置空闲计时', ctl.status().open === true);
    await new Promise((r2) => setTimeout(r2, 350));
    ok('port: 操作后 500ms 无操作自动关闭', ctl.status().open === false);
    ok('port: idle 关闭后 address 仍为页面地址', ctl.status().url === publicUrl);

    await ctl.open();
    const closedText = games.toolGame({ action: 'close' });
    ok('tool: close 生效', ctl.status().open === false && closedText.includes('已关闭'), closedText);
    const closedText2 = games.toolGame({ action: 'close' });
    ok('tool: 重复 close 友好', closedText2.includes('本来就是关着'));
    ok('tool: 关闭后 view 提示端口未开', (games.toolGame({ action: 'view' })).includes('端口未开'));
    const bad = games.toolGame({ action: 'nope' });
    ok('tool: 未知 action 列出 open/close', bad.includes('open') && bad.includes('close'));
  } finally {
    ctl.close('test');
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// 5) 悔棋回归：同意悔棋回退到上一个玩家回合（撤回 AI 应手 + 玩家最后一手，共 2 步），本地棋盘同步重建
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-games-test-'));
  const games = createGames({ ctx: {}, config: { dataDir: tmp, port: 7801 } });
  try {
    games.newGame('player', { from: 'tool' });
    let r = games.playerMove(7, 7);
    ok('undo: 玩家落子写入本地棋盘', r.ok === true && games.state.game.board[7][7] === 'X');
    r = games.aiMove(8, 8);
    ok('undo: AI 落子成功', r.ok === true && games.state.game.board[8][8] === 'O');
    games.playerMove(6, 6);
    games.aiMove(5, 5);
    ok('undo: 悔棋前轮到玩家且可悔棋', games.state.game.turn === 'player' && games.pageState().game.canUndo === true);

    const req = games.requestUndo();
    ok('undo: 玩家请求悔棋', req.ok === true && games.state.game.undoRequest != null);
    const before = games.state.game.moves.length;
    const t0 = Date.now();
    const decided = games.toolUndo({ accept: true });
    ok('undo: 同意悔棋立即完成（不死循环）', Date.now() - t0 < 1000 && decided.includes('已同意悔棋'), decided);
    const g = games.state.game;
    ok('undo: 回退到上一个玩家回合（-2 步）', g.moves.length === before - 2 && g.turn === 'player' && g.undoRequest === null);
    ok('undo: 本地棋盘同步重建', g.board[5][5] === '.' && g.board[6][6] === '.' && g.board[7][7] === 'X' && g.board[8][8] === 'O' && g.lastMove.x === 8 && g.lastMove.y === 8, g.lastMove && JSON.stringify(g.lastMove));
    const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'state.json'), 'utf8'));
    ok('undo: 悔棋结果已落盘且棋盘与棋谱一致', saved.rev === games.state.rev && saved.game.moves.length === 2 && saved.game.board[7][7] === 'X' && saved.game.board[6][6] === '.');

    const tool = createTools(games)[0];
    ok('wait: 默认超时 3 分钟（工具描述 180000）', String(tool.parameters.properties.timeout_ms.description).includes('180000'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// 6) 玩家离场提示：页面轮询断开 → wait 立即收到「玩家现在不在」；页面恢复轮询 → 「玩家回来了」
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-games-test-'));
  const port = 7812;
  const games = createGames({ ctx: {}, config: { dataDir: tmp, port, awayMs: 400 } });
  const ctl = createServerController(games, { port, host: '127.0.0.1', idleMs: 60000, log: () => {} });
  games.attachServer(ctl);
  const local = `http://127.0.0.1:${port}/`;
  try {
    const opened = await ctl.open();
    ok('away: 端口打开', opened.ok === true, JSON.stringify(opened));
    games.newGame('player', { from: 'tool' });
    const st = await (await fetch(local + 'api/state')).json();
    ok('away: 页面在线时 playerOnline=true', st.playerOnline === true);
    const waiting = games.toolGame({ action: 'wait', timeout_ms: 5000 });
    await new Promise((r2) => setTimeout(r2, 900));
    const text = await waiting;
    ok('away: 页面断开后 wait 收到玩家不在', text.includes('玩家现在不在'), text);
    const st2 = await (await fetch(local + 'api/state')).json();
    ok('away: 页面重新连接后 playerOnline 恢复', st2.playerOnline === true);
    const text2 = await games.toolGame({ action: 'wait', timeout_ms: 5000 });
    ok('away: 玩家回来事件', text2.includes('玩家回来了'), text2);
  } finally {
    ctl.close('test');
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

console.log(`\n全部通过：${passed} 项`);
