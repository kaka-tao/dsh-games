import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { loadState, saveState, defaultDataDir } from './store.js';
import { findMemePack, loadMemes, pickMeme, memeListText } from './memes.js';
import { engineBrief } from './engine.js';
import {
  SIZE, createBoard, coordLabel, colorName, otherColor, inBounds,
  placeStone, rebuildBoard, checkWin, isFull, boardText,
} from './gomoku.js';

const CHAT_LIMIT = 200;
const HISTORY_LIMIT = 50;
const DEFAULT_WAIT_MS = 180000; // wait/move 默认等待玩家动作的超时：3 分钟
const MAX_WAIT_MS = 3600000;
const DEFAULT_AWAY_MS = 6000; // 页面轮询断了这么久（毫秒）就提示 AI 玩家不在

export function createGames({ ctx, config = {}, log = (...a) => console.error('[dsh-games]', ...a) }) {
  const dataDir = config.dataDir || defaultDataDir();
  const stateFile = path.join(dataDir, 'state.json');
  const state = loadState(stateFile);
  const port = config.port ?? 7788;
  const host = config.host || '0.0.0.0';
  const rawAway = Number(config.awayMs);
  const awayMs = Number.isFinite(rawAway) && rawAway > 0 ? rawAway : DEFAULT_AWAY_MS;
  const awayCheckMs = Math.max(50, Math.min(1000, Math.floor(awayMs / 4)));
  let serverCtl = null;
  const memePackDir = findMemePack(config);
  const memes = loadMemes(memePackDir);
  if (!memePackDir) log('meme pack not found; memes disabled');
  else log(`meme pack: ${memePackDir} (${memes.length} memes)`);

  // 玩家动作事件队列 + 长轮询等待者：AI 用 game(action:"wait") 自己等，不再往会话里注入用户消息。
  const pendingEvents = [];
  const waiters = new Set();

  // 玩家页面在线状态：页面每 800ms 轮询 /api/state；超过 awayMs 没收到任何页面请求就提示 AI 玩家不在。
  let pageLastSeen = 0;
  let playerAway = false;

  function pageSeen() {
    if (playerAway) {
      playerAway = false;
      emitEvent({ type: 'back' });
    }
    pageLastSeen = Date.now();
  }

  function onServerClose() {
    pageLastSeen = 0;
    playerAway = false;
  }

  function checkPresence() {
    if (!pageLastSeen || playerAway) return;
    if (Date.now() - pageLastSeen > awayMs) {
      playerAway = true;
      emitEvent({ type: 'away' });
    }
  }

  const presenceTimer = setInterval(checkPresence, awayCheckMs);
  if (presenceTimer.unref) presenceTimer.unref();

  function service(name) {
    try {
      if (typeof ctx.get === 'function') {
        const s = ctx.get(name);
        if (s) return s;
      }
    } catch {}
    return ctx[name];
  }

  function agentsService() {
    return service('agents');
  }

  function touch() {
    state.rev = (state.rev || 0) + 1;
    try {
      saveState(stateFile, state);
    } catch (e) {
      log('save state failed', e);
    }
    // 有实际操作（落子/聊天/悔棋/开新局等状态变化）才重置端口空闲计时；页面轮询不算。
    try { serverCtl?.touch?.(); } catch {}
  }

  function pushChat(entry) {
    const msg = { id: randomUUID(), at: Date.now(), ...entry };
    state.chat.push(msg);
    if (state.chat.length > CHAT_LIMIT) state.chat.splice(0, state.chat.length - CHAT_LIMIT);
    touch();
    return msg;
  }

  function bindAgent(agent) {
    if (!agent || !agent.id) return;
    if (state.sessionId !== agent.id) {
      state.sessionId = agent.id;
      touch();
    }
  }

  function tryAutoBind() {
    if (state.sessionId) return;
    const svc = agentsService();
    if (!svc || typeof svc.list !== 'function') return;
    try {
      const list = svc.list();
      if (Array.isArray(list) && list.length === 1 && list[0]?.id) bindAgent(list[0]);
    } catch {}
  }

  function formatEvent(ev) {
    const g = state.game;
    if (ev.type === 'move') {
      let s = `玩家落子 ${ev.label}（x=${ev.x},y=${ev.y}，${ev.color === 'black' ? '黑' : '白'}，第 ${ev.n} 手）。`;
      if (ev.ended) {
        s += ev.winner === 'player' ? '玩家五子连珠，玩家胜，本局结束。' : '棋盘已满，平局，本局结束。';
      } else {
        s += `轮到你（${ev.aiColor === 'black' ? '黑' : '白'}）落子。`;
      }
      return s;
    }
    if (ev.type === 'chat') {
      const hint = g && g.turn === 'ai' ? '（轮到你落子）' : '';
      return `玩家说：${ev.text}${hint}`;
    }
    if (ev.type === 'undo') {
      return `玩家请求悔棋：想撤回 ${ev.label}（x=${ev.x},y=${ev.y}，以及之后你的应手）。请调用 game(action:"undo", accept=true|false) 决定。`;
    }
    if (ev.type === 'new') {
      return ev.first === 'ai'
        ? '玩家从页面开了新局：你执黑先手，轮到你落子。'
        : '玩家从页面开了新局：玩家执黑先手，你执白，等玩家落子。';
    }
    if (ev.type === 'away') {
      return '提示：玩家现在不在（页面已断开或浏览器已经关闭）。';
    }
    if (ev.type === 'back') {
      return '提示：玩家回来了（页面已重新连接）。';
    }
    return ev.text || '';
  }

  function emitEvent(ev) {
    pendingEvents.push(ev);
    if (pendingEvents.length > 200) pendingEvents.splice(0, pendingEvents.length - 200);
    if (waiters.size) {
      const batch = pendingEvents.splice(0, pendingEvents.length);
      for (const w of [...waiters]) w.resolve(batch);
    }
  }

  function waitForEvents(timeoutMs, signal) {
    if (pendingEvents.length) return Promise.resolve(pendingEvents.splice(0, pendingEvents.length));
    if (signal?.aborted) return Promise.resolve(null);
    return new Promise((resolve) => {
      const waiter = { resolve: null, timer: null, onAbort: null };
      const finish = (batch) => {
        clearTimeout(waiter.timer);
        if (signal && waiter.onAbort) signal.removeEventListener('abort', waiter.onAbort);
        waiters.delete(waiter);
        resolve(batch);
      };
      waiter.resolve = (batch) => finish(batch);
      waiter.timer = setTimeout(() => finish(null), timeoutMs);
      if (signal) {
        waiter.onAbort = () => finish(null);
        signal.addEventListener('abort', waiter.onAbort);
      }
      waiters.add(waiter);
    });
  }

  function attachServer(ctl) { serverCtl = ctl; }

  function url() {
    if (serverCtl && typeof serverCtl.address === 'function') return serverCtl.address();
    return `http://127.0.0.1:${port}/`;
  }

  function idleMinutesText() {
    const st = serverCtl && typeof serverCtl.status === 'function' ? serverCtl.status() : null;
    return st && st.idleMinutes ? st.idleMinutes : 15;
  }

  function addressText(st) {
    const list = st && Array.isArray(st.addresses) && st.addresses.length ? st.addresses : null;
    if (!list) return (st && st.url) || url();
    return list.map((a) => `${a.label}：${a.url}`).join('；');
  }

  // 端口状态提示：默认关闭；每次开启前先征得玩家同意（open 带 confirm=true）；
  // 默认监听 0.0.0.0，本机 / 同 Wi-Fi 手机 / 云服务器公网都能用；15 分钟无操作自动关。
  function serverHint() {
    const st = serverCtl && typeof serverCtl.status === 'function' ? serverCtl.status() : null;
    if (st && st.open) {
      return `页面已打开（监听 ${st.host}:${st.port}，${st.idleMinutes} 分钟无操作自动关闭；玩家不玩了可 game(action:"close") 提前关）。地址：${addressText(st)}。把可用地址发给玩家：本机浏览器用 127.0.0.1 地址；同 Wi-Fi 的手机/电脑用局域网地址；云服务器在安全组/防火墙放行 TCP ${st.port} 后用 公网IP:${st.port} 访问。`;
    }
    return `端口未开。每次开启前都要先征得玩家同意：先问玩家，同意后再调 game(action:"open", confirm=true) 打开（默认监听 ${st?.host || host}:${port}，本机 / 同 Wi-Fi 手机 / 云服务器公网可用；${idleMinutesText()} 分钟无操作自动关闭），并把地址（本机、局域网手机、公网）发给玩家。`;
  }

  function cloudHint() {
    return serverHint();
  }

  // 端口关着时的简短提醒（轮询超时 / 看局面时附带，提醒 AI 玩家要玩就先 open）。
  function portNote() {
    const st = serverCtl && typeof serverCtl.status === 'function' ? serverCtl.status() : null;
    if (st && st.open) return '';
    return `端口未开：玩家要下棋/看页面时，先征得玩家同意再 game(action:"open", confirm=true) 打开，并把地址发给玩家（默认监听 ${st?.host || host}:${port}，本机/手机/公网可用；${idleMinutesText()} 分钟无操作自动关闭）。`;
  }

  async function toolOpen(args = {}, exec) {
    if (exec?.agent) bindAgent(exec.agent);
    if (!serverCtl || typeof serverCtl.open !== 'function') return '端口控制不可用（服务器控制器未初始化）。';
    if (args.confirm !== true) {
      return '⚠️ 本次没有打开端口：每次打开前都必须先征得玩家同意。请先问玩家“可以打开页面端口吗？”，玩家明确同意后再调用 game(action:"open", confirm=true) 打开。';
    }
    const r = await serverCtl.open();
    if (!r.ok) return r.error || '端口打开失败。';
    const list = (r.addresses || []).map((a) => `- ${a.label}：${a.url}`).join('\n');
    const hasPublic = (r.addresses || []).some((a) => a.kind === 'public');
    const extra = r.alreadyOpen ? '\n（端口本来就是开着的，空闲计时已重置）' : '';
    return `页面已打开（监听 ${r.host}:${r.port}，${r.idleMinutes} 分钟无操作自动关闭）：\n${list}\n把地址发给玩家：本机浏览器用 127.0.0.1 地址；同 Wi-Fi 的手机/电脑用局域网地址；云服务器在安全组/防火墙放行 TCP ${r.port} 后用 公网IP:${r.port} 访问${hasPublic ? '（已配置公网地址）' : '（也可在 config 里配置 publicUrl 固定展示公网地址）'}。玩家不玩了可 game(action:"close") 提前关；开着但 ${r.idleMinutes} 分钟没任何操作（落子/聊天/悔棋/开新局）也会自动关。${extra}`;
  }

  function toolClose(exec) {
    if (exec?.agent) bindAgent(exec.agent);
    if (!serverCtl || typeof serverCtl.close !== 'function') return '端口控制不可用（服务器控制器未初始化）。';
    const wasOpen = Boolean(serverCtl.status?.().open);
    serverCtl.close('manual');
    return wasOpen
      ? '端口已关闭（游戏进度保留；要再开必须先征得玩家同意，再 game(action:"open", confirm=true)）。'
      : '端口本来就是关着的（游戏进度保留；要开必须先征得玩家同意，再 game(action:"open", confirm=true)）。';
  }

  // ---------- 本地引擎候选（只给 AI 参考，落子仍由 AI 自己调 game(move) 决定） ----------
  let engineHintCache = null;
  function engineHint() {
    const g = state.game;
    if (!g || !g.board || g.turn !== 'ai') return '';
    const key = `${g.id}:${g.moves.length}`;
    if (engineHintCache && engineHintCache.key === key) return engineHintCache.value;
    let value = '';
    try {
      value = engineBrief(g.board, g.aiColor);
    } catch (e) {
      log('engine hint failed', e);
    }
    engineHintCache = { key, value };
    return value;
  }

  // ---------- 废弃会话清理：停用 + 归档 + 摘出工作区 + 删文件（不备份） ----------

  async function removeSessionFiles(id) {
    if (!id) return [];
    const removed = [];
    const root = path.join(os.homedir(), '.dsh');
    try {
      const base = path.join(root, 'sessions');
      const groups = await fs.promises.readdir(base, { withFileTypes: true }).catch(() => []);
      for (const grp of groups) {
        if (!grp.isDirectory()) continue;
        const dir = path.join(base, grp.name, id);
        try {
          await fs.promises.rm(dir, { recursive: true, force: true });
          removed.push(dir);
        } catch (e) {
          log('remove session dir failed', dir, e);
        }
      }
    } catch (e) {
      log('scan sessions failed', e);
    }
    try {
      const pc = path.join(root, 'storages', 'session_projcache', 'sessions');
      const files = await fs.promises.readdir(pc).catch(() => []);
      for (const f of files) {
        if (f === `${id}.json` || f.startsWith(`${id}.`)) {
          const p = path.join(pc, f);
          await fs.promises.rm(p, { force: true });
          removed.push(p);
        }
      }
    } catch (e) {
      log('scan projcache failed', e);
    }
    return removed;
  }

  async function sessionFilesExist(id) {
    try {
      const base = path.join(os.homedir(), '.dsh', 'sessions');
      const groups = await fs.promises.readdir(base, { withFileTypes: true }).catch(() => []);
      for (const grp of groups) {
        if (!grp.isDirectory()) continue;
        try {
          await fs.promises.access(path.join(base, grp.name, id));
          return true;
        } catch {}
      }
    } catch {}
    return false;
  }

  async function pruneStaleSessions(reg) {
    if (!reg || typeof reg.list !== 'function') return;
    try {
      const listed = await reg.list();
      const list = Array.isArray(listed) ? listed : (Array.isArray(listed?.workspaces) ? listed.workspaces : Object.values(listed?.workspaces || listed || {}));
      for (const w of list) {
        if (!w || typeof w.detachSession !== 'function') continue;
        for (const sid of [...(w.sessionIds || [])]) {
          if (await sessionFilesExist(sid)) continue;
          try {
            await w.detachSession(sid);
            log('pruned stale session ref', sid, 'from', w.path || w.id);
          } catch (e) {
            log('prune detach failed', sid, e);
          }
        }
      }
    } catch (e) {
      log('prune workspace registry failed', e);
    }
  }

  async function retireSession(id) {
    if (!id || id === state.sessionId) return;
    const reg = service('workspaceRegistry');
    if (!reg || typeof reg.archiveSession !== 'function') throw new Error('workspaceRegistry 未就绪');
    try {
      await reg.archiveSession(id, { stopActivity: true });
    } catch (e) {
      log('archive retired session failed', id, e);
    }
    await removeSessionFiles(id);
    await pruneStaleSessions(reg);
  }

  let sweepTimer = null;
  let sweepTries = 0;
  async function sweepRetiredSessions() {
    const ids = Array.isArray(state.retiredSessionIds) ? [...state.retiredSessionIds] : [];
    if (!ids.length) return;
    const reg = service('workspaceRegistry');
    if (!reg || typeof reg.archiveSession !== 'function') {
      if (sweepTries < 10) {
        sweepTries++;
        sweepTimer = setTimeout(() => {
          sweepRetiredSessions().catch((e) => log('sweep retired session failed', e));
        }, 1000);
      }
      return;
    }
    sweepTries = 0;
    for (const id of ids) {
      if (!id || id === state.sessionId) continue;
      await retireSession(id);
      state.retiredSessionIds = (state.retiredSessionIds || []).filter((x) => x !== id);
      touch();
    }
    state.retiredSessionIds = (state.retiredSessionIds || []).filter((x) => x && x !== state.sessionId);
    touch();
  }

  function newGame(first = 'player', options = {}) {
    const playerFirst = first !== 'ai';
    engineHintCache = null;
    const playerColor = playerFirst ? 'black' : 'white';
    const aiColor = otherColor(playerColor);
    state.game = {
      id: randomUUID(),
      size: SIZE,
      board: createBoard(),
      playerColor,
      aiColor,
      turn: playerFirst ? 'player' : 'ai',
      moves: [],
      winner: null,
      lastMove: null,
      undoRequest: null,
      startedAt: Date.now(),
      endedAt: null,
    };
    const g = state.game;
    pushChat({
      from: 'system',
      kind: 'system',
      text: `新局开始：${playerFirst ? '你执黑先手，AI 执白' : 'AI 执黑先手，你执白'}`,
    });
    if (options.from === 'page') {
      emitEvent({ type: 'new', first: playerFirst ? 'player' : 'ai' });
    }
    return g;
  }

  function finish(g, winner) {
    if (g.turn === 'over') return;
    g.turn = 'over';
    g.winner = winner;
    g.endedAt = Date.now();
    if (winner === 'player') state.record.player++;
    else if (winner === 'ai') state.record.ai++;
    else state.record.draw++;
    state.history.push({
      id: g.id,
      winner,
      playerColor: g.playerColor,
      aiColor: g.aiColor,
      startedAt: g.startedAt,
      endedAt: g.endedAt,
      moves: g.moves.map((m) => ({ x: m.x, y: m.y, color: m.color })),
    });
    if (state.history.length > HISTORY_LIMIT) state.history.splice(0, state.history.length - HISTORY_LIMIT);
    const label = winner === 'player' ? '你赢了！' : winner === 'ai' ? 'AI 赢了' : '平局';
    pushChat({
      from: 'system',
      kind: 'system',
      text: `对局结束：${label} 总战绩 AI ${state.record.ai} : ${state.record.player} 我${state.record.draw ? `（平 ${state.record.draw}）` : ''}`,
    });
  }

  function playerMove(x, y) {
    tryAutoBind();
    const g = state.game;
    if (!g) return { ok: false, error: '还没有对局，请先开新局。' };
    if (g.turn === 'over') return { ok: false, error: '对局已结束。' };
    if (g.turn !== 'player') return { ok: false, error: '还没轮到你落子。' };
    if (!inBounds(x, y) || g.board[y][x] !== '.') return { ok: false, error: '这个位置不能落子。' };
    placeStone(g, x, y, g.playerColor);
    const label = coordLabel(x, y);
    const win = checkWin(g.board, x, y, g.playerColor);
    let ended = false;
    if (win) {
      finish(g, 'player');
      ended = true;
    } else if (isFull(g.board)) {
      finish(g, 'draw');
      ended = true;
    } else {
      g.turn = 'ai';
    }
    touch();
    emitEvent({
      type: 'move', x, y, label, n: g.moves.length,
      color: g.playerColor, aiColor: g.aiColor,
      ended, winner: ended ? g.winner : null,
    });
    return { ok: true };
  }

  function aiMove(x, y) {
    const g = state.game;
    if (!g) return { ok: false, text: '还没有对局。' };
    if (g.turn === 'over') return { ok: false, text: `对局已结束（${g.winner === 'player' ? '玩家胜' : g.winner === 'ai' ? '你胜' : '平局'}）。` };
    if (g.turn !== 'ai') return { ok: false, text: '现在不是你的回合（轮到玩家）。' };
    if (!inBounds(x, y) || g.board[y][x] !== '.') return { ok: false, text: `位置 (${x},${y}) 无效或已有子。` };
    placeStone(g, x, y, g.aiColor);
    const label = coordLabel(x, y);
    const win = checkWin(g.board, x, y, g.aiColor);
    let result;
    if (win) {
      finish(g, 'ai');
      result = '五子连珠，你赢了！';
    } else if (isFull(g.board)) {
      finish(g, 'draw');
      result = '棋盘已满，平局。';
    } else {
      g.turn = 'player';
      result = '轮到玩家。';
    }
    touch();
    return {
      ok: true,
      text: `你落子 ${label}（x=${x},y=${y}，${colorName(g.aiColor)}）。${result}`,
    };
  }

  function playerChat(text) {
    tryAutoBind();
    const t = String(text ?? '').trim();
    if (!t) return { ok: false, error: '消息为空。' };
    if (t.length > 2000) return { ok: false, error: '消息太长了。' };
    pushChat({ from: 'player', kind: 'say', text: t });
    emitEvent({ type: 'chat', text: t });
    return { ok: true };
  }

  function aiSay(text) {
    const t = String(text ?? '').trim();
    if (!t) return '消息为空，没有发送。';
    pushChat({ from: 'ai', kind: 'say', text: t });
    return '已发送。';
  }

  function aiThink(text) {
    const t = String(text ?? '').trim();
    if (!t) return '内容为空，没有发送。';
    pushChat({ from: 'ai', kind: 'think', text: t });
    return '已发送。';
  }

  function aiMeme(options = {}) {
    const m = pickMeme(memes, options);
    if (!m) return memes.length ? '没有找到匹配的表情包。可以用 game(action:"memes") 查看全部表情包。' : '表情包库为空。';
    pushChat({
      from: 'ai',
      kind: 'meme',
      meme: { path: m.path, tag: m.tag, caption: m.caption },
      text: m.caption || m.path,
    });
    return `已发送表情包：[${m.tag}] ${m.caption || m.path}`;
  }

  function listMemes() {
    return memeListText(memes);
  }

  function clearChat() {
    const n = state.chat.length;
    if (n) {
      state.chat.length = 0;
      touch();
    }
    return { ok: true, cleared: n };
  }

  function clearHistory() {
    const n = state.history.length;
    if (n) {
      state.history.length = 0;
      touch();
    }
    return { ok: true, cleared: n };
  }

  function requestUndo() {
    tryAutoBind();
    const g = state.game;
    if (!g) return { ok: false, error: '还没有对局。' };
    if (g.turn === 'over') return { ok: false, error: '对局已结束，不能悔棋。' };
    if (g.turn !== 'player') return { ok: false, error: '等 AI 落子之后再悔棋。' };
    if (g.undoRequest) return { ok: false, error: '已经请求过了，等 AI 回应。' };
    const lastP = [...g.moves].reverse().find((m) => m.color === g.playerColor);
    if (!lastP) return { ok: false, error: '你还没有落子。' };
    g.undoRequest = { at: Date.now(), move: { x: lastP.x, y: lastP.y, label: coordLabel(lastP.x, lastP.y) } };
    touch();
    emitEvent({ type: 'undo', label: g.undoRequest.move.label, x: g.undoRequest.move.x, y: g.undoRequest.move.y });
    return { ok: true };
  }

  function undoDecision(accept) {
    const g = state.game;
    if (!g || !g.undoRequest) return { ok: false, text: '当前没有悔棋请求。' };
    if (accept) {
      const removed = [];
      while (g.moves.length && g.moves[g.moves.length - 1].color !== g.playerColor) {
        removed.push(g.moves.pop());
      }
      if (g.moves.length && g.moves[g.moves.length - 1].color === g.playerColor) {
        removed.push(g.moves.pop());
      }
      rebuildBoard(g);
      g.turn = 'player';
      g.winner = null;
      g.endedAt = null;
      g.undoRequest = null;
      const names = removed
        .reverse()
        .map((m) => `${coordLabel(m.x, m.y)}(${colorName(m.color)})`)
        .join('、');
      pushChat({ from: 'system', kind: 'system', text: `悔棋成功：撤回 ${names}` });
      return { ok: true, text: `已同意悔棋，撤回 ${names}。现在轮到玩家。` };
    }
    g.undoRequest = null;
    pushChat({ from: 'system', kind: 'system', text: 'AI 拒绝了悔棋请求' });
    return { ok: true, text: '已拒绝悔棋。' };
  }

  function movesText(g) {
    if (!g.moves.length) return '（还没有落子）';
    return g.moves
      .map((m, i) => `${i + 1}.${m.color === g.playerColor ? '我' : 'AI'} ${coordLabel(m.x, m.y)}`)
      .join(' ');
  }

  function viewText() {
    const g = state.game;
    if (!g) {
      return `当前没有对局。${serverHint()}`;
    }
    const turnText = g.turn === 'over'
      ? `已结束（${g.winner === 'player' ? '玩家胜' : g.winner === 'ai' ? '你胜' : '平局'}）`
      : g.turn === 'ai' ? '轮到你' : '轮到玩家';
    const undoText = g.undoRequest ? ` | 悔棋请求：撤回 ${g.undoRequest.move.label}` : '';
    const awayText = playerAway ? '\n提示：玩家现在不在（页面已断开或浏览器已经关闭）。' : '';
    return `五子棋 15×15 | 第 ${g.moves.length} 手 | 你执${colorName(g.aiColor)} | ${turnText} | 战绩 AI ${state.record.ai} : ${state.record.player} 我${state.record.draw ? ` 平 ${state.record.draw}` : ''}${undoText}\n棋谱：${movesText(g)}\n${boardText(g)}${awayText}`;
  }

  function historyState() {
    // 新的在前；给页面的复刻用
    return state.history
      .map((h, i) => ({
        no: state.history.length - i,
        id: h.id,
        at: h.endedAt,
        winner: h.winner,
        result: h.winner === 'player' ? '玩家胜' : h.winner === 'ai' ? 'AI 胜' : '平局',
        playerColor: h.playerColor,
        aiColor: h.aiColor,
        moves: h.moves.map((m, j) => ({
          n: j + 1, x: m.x, y: m.y,
          label: coordLabel(m.x, m.y),
          color: m.color,
          by: m.color === h.playerColor ? 'player' : 'ai',
        })),
      }))
      .reverse();
  }

  function historyText(args = {}) {
    const list = historyState();
    if (!list.length) return '还没有已结束的对局记录。';
    const idx = Number(args.index);
    if (Number.isInteger(idx) && idx >= 1 && idx <= list.length) {
      const h = list[idx - 1];
      const moves = h.moves
        .map((m) => `${m.n}.${m.by === 'player' ? '我' : 'AI'} ${m.label}`)
        .join(' ');
      return `第 ${h.no} 局（${h.result}，${h.moves.length} 手）：${moves}`;
    }
    return list
      .map((h, i) => `${i + 1}. 第 ${h.no} 局 · ${h.result} · ${h.moves.length} 手 · ${new Date(h.at).toLocaleString('zh-CN')}`)
      .join('\n');
  }

  function publicGame(g) {
    if (!g) return null;
    return {
      board: g.board,
      playerColor: g.playerColor,
      aiColor: g.aiColor,
      turn: g.turn,
      winner: g.winner,
      lastMove: g.lastMove,
      moves: g.moves.map((m, i) => ({
        n: i + 1,
        x: m.x,
        y: m.y,
        label: coordLabel(m.x, m.y),
        color: m.color,
        by: m.color === g.playerColor ? 'player' : 'ai',
      })),
      undoRequest: g.undoRequest ? { move: g.undoRequest.move } : null,
      canUndo: g.turn === 'player' && !g.undoRequest && g.moves.some((m) => m.color === g.playerColor),
      moveCount: g.moves.length,
      startedAt: g.startedAt,
      endedAt: g.endedAt,
    };
  }

  function pageState() {
    const svc = agentsService();
    let agent;
    try {
      agent = state.sessionId && svc && typeof svc.get === 'function' ? svc.get(state.sessionId) : undefined;
    } catch {}
    return {
      rev: state.rev,
      bound: Boolean(state.sessionId),
      online: Boolean(agent),
      playerOnline: pageLastSeen > 0 && !playerAway,
      aiStatus: agent ? agent.status : 'offline',
      aiWaiting: waiters.size > 0,
      game: publicGame(state.game),
      record: state.record,
      chat: state.chat,
    };
  }

  function toolNew(args = {}, exec) {
    if (exec?.agent) bindAgent(exec.agent);
    const first = args.first === 'ai' ? 'ai' : 'player';
    newGame(first, { from: 'tool' });
    const hint = first === 'ai' ? engineHint() : '';
    return `已开新局：${first === 'ai' ? '你执黑先手' : '玩家执黑先手，你执白'}。${serverHint()}\n${first === 'ai' ? '轮到你落子。' : '接下来 game(action:"wait") 等玩家动作（落子/聊天/悔棋/开新局）。棋盘自己记即可（15×15，列 A-O=x0-14，行 1-15=y0-14），不必每步 view。'}${hint ? '\n\n' + hint : ''}`;
  }

  async function toolMove(args = {}, exec) {
    if (exec?.agent) bindAgent(exec.agent);
    const r = aiMove(Number(args.x), Number(args.y));
    let out = r.text;
    if (!r.ok) return out;
    if (typeof args.say === 'string' && args.say.trim()) out += '\n' + aiSay(args.say);
    if (typeof args.think === 'string' && args.think.trim()) out += '\n' + aiThink(args.think);
    if (args.meme !== undefined && args.meme !== null && args.meme !== '') {
      const kw = /^\d+$/.test(String(args.meme)) ? { index: Number(args.meme) } : { query: String(args.meme) };
      out += '\n' + aiMeme(kw);
    }
    const g = state.game;
    if (!g || g.turn !== 'player') return out;
    let timeoutMs = Number(args.timeout_ms);
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) timeoutMs = DEFAULT_WAIT_MS;
    timeoutMs = Math.min(Math.max(timeoutMs, 1000), MAX_WAIT_MS);
    const batch = await waitForEvents(timeoutMs, exec?.signal);
    if (!batch) {
      if (exec?.signal?.aborted) return out + '\n（等待被中断：欢迎回来，必要时 game(action:"view") 看下局面再继续。）';
      return out + '\n（等待超时：玩家还没有动作。下一步调用 game(action:"wait") 继续等。）' + (playerAway ? '\n提示：玩家现在不在（页面已断开或浏览器已经关闭）。' : '') + (portNote() ? '\n' + portNote() : '');
    }
    out += '\n' + batch.map(formatEvent).join('\n');
    const hint = engineHint();
    if (hint) out += '\n\n' + hint;
    return out;
  }

  async function toolWait(args = {}, exec) {
    if (exec?.agent) bindAgent(exec.agent);
    let timeoutMs = Number(args.timeout_ms);
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) timeoutMs = DEFAULT_WAIT_MS;
    timeoutMs = Math.min(Math.max(timeoutMs, 1000), MAX_WAIT_MS);
    const batch = await waitForEvents(timeoutMs, exec?.signal);
    if (!batch) {
      if (exec?.signal?.aborted) return '（等待被中断：欢迎回来，必要时 game(action:"view") 看下局面再继续。）';
      return '（等待超时：玩家还没有动作。可以再次调用 game(action:"wait") 继续等。）' + (playerAway ? '\n提示：玩家现在不在（页面已断开或浏览器已经关闭）。' : '') + (portNote() ? '\n' + portNote() : '');
    }
    let text = batch.map(formatEvent).join('\n');
    const hint = engineHint();
    if (hint) text += '\n\n' + hint;
    return text;
  }

  function toolHistory(args = {}, exec) {
    if (exec?.agent) bindAgent(exec.agent);
    return historyText(args);
  }

  function toolUndo(args = {}, exec) {
    if (exec?.agent) bindAgent(exec.agent);
    const r = undoDecision(args.accept === true);
    return r.text;
  }

  function toolSay(args = {}, exec) {
    if (exec?.agent) bindAgent(exec.agent);
    return aiSay(args.text);
  }

  function toolThink(args = {}, exec) {
    if (exec?.agent) bindAgent(exec.agent);
    return aiThink(args.text);
  }

  function toolMeme(args = {}, exec) {
    if (exec?.agent) bindAgent(exec.agent);
    return aiMeme(args);
  }

  function toolMemes(_args = {}, exec) {
    if (exec?.agent) bindAgent(exec.agent);
    return listMemes();
  }

  function toolView(_args = {}, exec) {
    if (exec?.agent) bindAgent(exec.agent);
    let text = viewText();
    if (state.game && portNote()) text += '\n' + portNote();
    const hint = engineHint();
    if (hint) text += '\n\n' + hint;
    return text;
  }

  function toolGame(args = {}, exec) {
    const action = args.action;
    switch (action) {
      case 'new': return toolNew(args, exec);
      case 'wait': return toolWait(args, exec);
      case 'move': return toolMove(args, exec);
      case 'view': return toolView(args, exec);
      case 'undo': return toolUndo(args, exec);
      case 'history': return toolHistory(args, exec);
      case 'say': return toolSay(args, exec);
      case 'think': return toolThink(args, exec);
      case 'meme': return toolMeme(args, exec);
      case 'memes': return toolMemes(args, exec);
      case 'open': return toolOpen(args, exec);
      case 'close': return toolClose(exec);
      default: return `未知 action：${action}。可用：new/open/close/wait/move/view/undo/history/say/think/meme/memes`;
    }
  }

  return {
    state, memes, memePackDir, url, cloudHint, serverHint, attachServer,
    pageSeen, onServerClose,
    newGame, playerMove, aiMove, playerChat, clearChat, clearHistory, requestUndo, undoDecision,
    pageState, historyState, viewText, bindAgent, sweepRetiredSessions,
    toolOpen, toolClose, toolNew, toolMove, toolWait, toolHistory, toolUndo, toolSay, toolThink, toolMeme, toolMemes, toolView, toolGame,
  };
}
