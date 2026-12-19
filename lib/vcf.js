// VCF（Victory by Continuous Four，连续冲四必胜）与反 VCF 搜索。
// 移植并精简自 6.txt 的 GomokuBrainV6（Clawmoku 参考算法）：
//   - 只保留 VCF/反 VCF 真正需要的棋型：five / open4 / rush4（含跳冲四）
//   - 只做“参谋”：返回候选序列/破坏点，不做随机落子，不改外部状态
// 棋盘坐标：x=列 0-14，y=行 0-14；字符 'X'（黑）/ 'O'（白）/ '.'（空）。

import { SIZE } from './gomoku.js';

const N = SIZE;
const DIRS = [[0, 1], [1, 0], [1, 1], [1, -1]];

const keyOf = (x, y) => y * N + x;
const inBoard = (x, y) => x >= 0 && x < N && y >= 0 && y < N;
const other = (ch) => (ch === 'X' ? 'O' : 'X');

function toBoard(flat) {
  const b = [];
  for (let y = 0; y < N; y++) {
    const row = new Array(N);
    for (let x = 0; x < N; x++) row[x] = flat[y * N + x];
    b.push(row);
  }
  return b;
}

function nearbyEmpties(b, radius = 2) {
  const set = new Set();
  let any = false;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      if (b[y][x] === '.') continue;
      any = true;
      const y0 = Math.max(0, y - radius), y1 = Math.min(N - 1, y + radius);
      const x0 = Math.max(0, x - radius), x1 = Math.min(N - 1, x + radius);
      for (let ny = y0; ny <= y1; ny++) {
        for (let nx = x0; nx <= x1; nx++) {
          if (b[ny][nx] === '.') set.add(keyOf(nx, ny));
        }
      }
    }
  }
  if (!any) return [];
  return [...set];
}

function hasFiveAt(b, x, y, ch) {
  for (const [dx, dy] of DIRS) {
    let cnt = 1;
    for (const sign of [1, -1]) {
      let cx = x + dx * sign, cy = y + dy * sign;
      while (inBoard(cx, cy) && b[cy][cx] === ch) {
        cnt++;
        cx += dx * sign;
        cy += dy * sign;
      }
    }
    if (cnt >= 5) return true;
  }
  return false;
}

// 取 (x,y) 沿 (dx,dy) 的 9 格窗口，识别 five / open4 / rush4（含跳冲四）。
// 返回 [{ type, empties: [[x,y], ...] }]（只需空位，不需要 positions）。
function analyzeLine(b, x, y, dx, dy, ch) {
  const line = [];
  for (let i = 0; i < 9; i++) {
    const nx = x - 4 * dx + i * dx;
    const ny = y - 4 * dy + i * dy;
    if (inBoard(nx, ny)) line.push({ x: nx, y: ny, c: b[ny][nx] });
    else line.push({ x: nx, y: ny, c: '#' });
  }
  let s = '';
  for (const p of line) {
    s += p.c === '#' ? '#' : p.c === '.' ? '_' : p.c === ch ? 'O' : 'X';
  }
  const out = [];
  const emptiesAt = (idx, j) => [line[idx + j].x, line[idx + j].y];
  if (s.includes('OOOOO')) out.push({ type: 'five', empties: [] });

  for (let idx = s.indexOf('_OOOO_'); idx >= 0; idx = s.indexOf('_OOOO_', idx + 1)) {
    out.push({ type: 'open4', empties: [emptiesAt(idx, 0), emptiesAt(idx, 5)] });
  }
  for (const jp of ['O_OOO', 'OO_OO', 'OOO_O']) {
    for (let idx = s.indexOf(jp); idx >= 0; idx = s.indexOf(jp, idx + 1)) {
      out.push({ type: 'rush4', empties: [emptiesAt(idx, jp.indexOf('_'))] });
    }
  }
  for (const [rp, e] of [['XOOOO_', 5], ['_OOOOX', 0], ['X_OOOO', 1], ['OOOO_X', 4], ['#OOOO_', 5], ['_OOOO#', 0]]) {
    for (let idx = s.indexOf(rp); idx >= 0; idx = s.indexOf(rp, idx + 1)) {
      out.push({ type: 'rush4', empties: [emptiesAt(idx, e)] });
    }
  }
  return out;
}

// 落子 (x,y) 后，沿该子四条线统计“下一步能直接成五”的空点集合。
// 只用于刚落的这一手（窗口覆盖其四条线 ±4 格）。
function winsAfter(b, x, y, ch) {
  const wins = new Set();
  for (const [dx, dy] of DIRS) {
    for (const p of analyzeLine(b, x, y, dx, dy, ch)) {
      if (p.type !== 'open4' && p.type !== 'rush4') continue;
      for (const [ex, ey] of p.empties) {
        if (b[ey][ex] === '.') wins.add(keyOf(ex, ey));
      }
    }
  }
  return wins;
}

// 当前局面 color 方是否存在“一步成五”的点（用于防止对手被逼堵时反成四/五）。
function hasImmediateWin(b, ch) {
  for (const k of nearbyEmpties(b, 2)) {
    const x = k % N, y = (k - x) / N;
    b[y][x] = ch;
    const win = hasFiveAt(b, x, y, ch);
    b[y][x] = '.';
    if (win) return true;
  }
  return false;
}

// 所有能“造四”的落子点（冲四/活四/直接五连），按赢点数量与中心距排序。
function findFourMoves(b, ch) {
  const moves = [];
  for (const k of nearbyEmpties(b, 2)) {
    const ex = k % N, ey = (k - ex) / N;
    if (b[ey][ex] !== '.') continue;
    b[ey][ex] = ch;
    let isFive = false;
    const wins = new Set();
    for (const [dx, dy] of DIRS) {
      for (const p of analyzeLine(b, ex, ey, dx, dy, ch)) {
        if (p.type === 'five') { isFive = true; break; }
        if (p.type === 'open4' || p.type === 'rush4') {
          for (const [wx, wy] of p.empties) {
            if (b[wy][wx] === '.') wins.add(keyOf(wx, wy));
          }
        }
      }
      if (isFive) break;
    }
    b[ey][ex] = '.';
    if (isFive) moves.push({ x: ex, y: ey, wins: new Set([k]) });
    else if (wins.size) moves.push({ x: ex, y: ey, wins });
  }
  const center = (N - 1) / 2;
  moves.sort((a, b2) => (
    b2.wins.size - a.wins.size
    || (Math.abs(a.x - center) + Math.abs(a.y - center)) - (Math.abs(b2.x - center) + Math.abs(b2.y - center))
    || a.y - b2.y || a.x - b2.x
  ));
  return moves;
}

function vcfSearchBoard(b, ch, { maxDepth = 15, timeMs = 500 } = {}) {
  const opp = other(ch);
  const deadline = Date.now() + Math.max(20, Number(timeMs) || 500);
  let timedOut = false;
  let nodes = 0;

  function search(depth) {
    if (depth > maxDepth) return null;
    if (Date.now() > deadline) { timedOut = true; return null; }
    nodes++;
    const fours = findFourMoves(b, ch);
    if (!fours.length) return null;
    for (const mv of fours) {
      if (Date.now() > deadline) { timedOut = true; return null; }
      b[mv.y][mv.x] = ch;
      let result = null;
      if (hasFiveAt(b, mv.x, mv.y, ch)) {
        result = [[mv.x, mv.y]];
      } else {
        const wins = winsAfter(b, mv.x, mv.y, ch);
        if (wins.size >= 2 && !hasImmediateWin(b, opp)) {
          // 活四/双冲四：对手堵不完（且对手自己没有一步成五抢先）。
          result = [[mv.x, mv.y]];
        } else if (wins.size === 1) {
          const k = wins.values().next().value;
          const bx = k % N, by = (k - bx) / N;
          if (b[by][bx] === '.') {
            b[by][bx] = opp;
            const oppFive = hasFiveAt(b, bx, by, opp);
            if (!oppFive && !hasImmediateWin(b, opp)) {
              const rest = search(depth + 1);
              if (rest) result = [[mv.x, mv.y], ...rest];
            }
            b[by][bx] = '.';
          }
        }
      }
      b[mv.y][mv.x] = '.';
      if (result) return result;
    }
    return null;
  }

  const seq = search(0);
  return { seq, timedOut, nodes };
}

/**
 * 对自己做 VCF 搜索：返回 { seq: [[x,y],...] | null, timedOut, nodes }。
 * 超时返回 null 且 timedOut=true（结果不确定，调用方按“未找到”处理）。
 */
export function vcfSearchFlat(flat, ch, opts = {}) {
  return vcfSearchBoard(toBoard(flat), ch, opts);
}

/**
 * 对手有 VCF 时，找出能破坏它的落子点：
 * 对 VCF 序列里的空点逐个试放己方子，再看对手 VCF 是否消失（超时不算“已破坏”）。
 * 返回 { foundOppVcf, oppSeq, points: [{x,y}], timedOut }。
 */
export function findVcfDisruptFlat(flat, opp, my, opts = {}) {
  const maxDepth = opts.maxDepth ?? 12;
  const timeMs = opts.timeMs ?? 250;
  const testMs = opts.testMs ?? 60;
  const maxPoints = opts.maxPoints ?? 6;
  const b = toBoard(flat);
  const root = vcfSearchBoard(b, opp, { maxDepth, timeMs });
  if (!root.seq || !root.seq.length) {
    return { foundOppVcf: false, oppSeq: null, points: [], timedOut: root.timedOut };
  }
  const seen = new Set();
  const points = [];
  const deadline = Date.now() + Math.max(40, Number(opts.totalMs) || 400);
  let timedOut = false;
  for (const [px, py] of root.seq) {
    if (points.length >= maxPoints) break;
    if (Date.now() > deadline) { timedOut = true; break; }
    const k = keyOf(px, py);
    if (seen.has(k)) continue;
    seen.add(k);
    if (b[py][px] !== '.') continue;
    b[py][px] = my;
    const check = vcfSearchBoard(b, opp, { maxDepth: Math.min(maxDepth, 10), timeMs: testMs });
    b[py][px] = '.';
    if (check.timedOut) { timedOut = true; continue; }
    if (!check.seq) points.push({ x: px, y: py });
  }
  return { foundOppVcf: true, oppSeq: root.seq, points, timedOut };
}
