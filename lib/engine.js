// 本地五子棋引擎：只负责算候选点并给推荐，最终落子仍由 AI 自己调用 game(move) 决定。
// 纯 JS、无依赖、无棋盘状态；输入 15x15 盘面（行字符串，X/O/.），输出候选与中文理由。
import { SIZE, LETTERS, coordLabel, STONE, otherColor } from './gomoku.js';
import { vcfSearchFlat, findVcfDisruptFlat } from './vcf.js';

const N = SIZE;
const WIN_LINE = 10_000_000;
const OPEN_FOUR = 1_000_000;
const FOUR = 100_000;
const OPEN_THREE = 20_000;
const THREE = 5_000;
const OPEN_TWO = 500;
const TWO = 100;
const ONE = 10;
const TERMINAL_WIN = 1_000_000_000;

// ---------- 预计算所有长度 >= 5 的直线（行/列/两向斜线） ----------
const idxAt = (x, y) => y * N + x;
const LINES = [];
const LINES_AT = Array.from({ length: N * N }, () => []);
{
  const addLine = (cells) => {
    if (cells.length < 5) return;
    const li = LINES.length;
    LINES.push(cells);
    for (const c of cells) LINES_AT[c].push(li);
  };
  for (let y = 0; y < N; y++) addLine(Array.from({ length: N }, (_, x) => idxAt(x, y)));
  for (let x = 0; x < N; x++) addLine(Array.from({ length: N }, (_, y) => idxAt(x, y)));
  for (let x = 0; x < N; x++) {
    const cells = [];
    for (let i = 0; x + i < N && i < N; i++) cells.push(idxAt(x + i, i));
    addLine(cells);
  }
  for (let y = 1; y < N; y++) {
    const cells = [];
    for (let i = 0; y + i < N && i < N; i++) cells.push(idxAt(i, y + i));
    addLine(cells);
  }
  for (let x = 0; x < N; x++) {
    const cells = [];
    for (let i = 0; x - i >= 0 && i < N; i++) cells.push(idxAt(x - i, i));
    addLine(cells);
  }
  for (let y = 1; y < N; y++) {
    const cells = [];
    for (let i = 0; y + i < N && i < N; i++) cells.push(idxAt(N - 1 - i, y + i));
    addLine(cells);
  }
}

// ---------- 棋型识别（按一条直线上的最大棋型打分） ----------
const RX = {};
for (const ch of ['X', 'O']) {
  const o = ch === 'X' ? 'O' : 'X';
  const rep = (s) => s.replaceAll('M', ch);
  RX[ch] = {
    other: new RegExp(o, 'g'),
    win: new RegExp(rep('MMMMM')),
    openFour: new RegExp(rep('\\.MMMM\\.')),
    four: new RegExp(rep('(?:MMMM\\.|\\.MMMM|MMM\\.M|MM\\.MM|M\\.MMM)')),
    openThree: new RegExp(rep('(?:\\.MMM\\.|\\.MM\\.M\\.|\\.M\\.MM\\.)')),
    three: new RegExp(rep('MMM')),
    gapThree: new RegExp(rep('(?:MM\\.M|M\\.MM)')),
    openTwo: new RegExp(rep('\\.MM\\.')),
    two: new RegExp(rep('MM')),
  };
}

function lineScore(text, ch) {
  const rx = RX[ch];
  const t = text.replace(rx.other, '#');
  if (rx.win.test(t)) return WIN_LINE;
  if (rx.openFour.test(t)) return OPEN_FOUR;
  if (rx.four.test(t)) return FOUR;
  if (rx.openThree.test(t)) return OPEN_THREE;
  if (rx.three.test(t)) return THREE;
  if (rx.gapThree.test(t)) return THREE;
  if (rx.openTwo.test(t)) return OPEN_TWO;
  if (rx.two.test(t)) return TWO;
  return ONE;
}

function lineText(flat, line) {
  let s = '';
  for (let i = 0; i < line.length; i++) s += flat[line[i]];
  return s;
}

function boardScore(flat, ch) {
  let total = 0;
  for (let i = 0; i < LINES.length; i++) {
    total += lineScore(lineText(flat, LINES[i]), ch);
  }
  return total;
}

function evaluate(flat, me) {
  const opp = me === 'X' ? 'O' : 'X';
  return boardScore(flat, me) - 1.08 * boardScore(flat, opp);
}

// 在空点 (x,y) 下 ch 后，该点所在 4 条线的增益（含总数与逐线明细）
function pointBreakdown(flat, x, y, ch) {
  const idx = y * N + x;
  const dirs = [];
  let total = 0;
  if (flat[idx] !== '.') return { total: 0, dirs };
  for (const li of LINES_AT[idx]) {
    const line = LINES[li];
    let before = '';
    let after = '';
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      before += flat[c];
      after += c === idx ? ch : flat[c];
    }
    const delta = lineScore(after, ch) - lineScore(before, ch);
    if (delta > 0) total += delta;
    dirs.push(delta);
  }
  return { total, dirs };
}

function pointScore(flat, x, y, ch) {
  const idx = y * N + x;
  if (flat[idx] !== '.') return 0;
  let total = 0;
  for (const li of LINES_AT[idx]) {
    const line = LINES[li];
    let before = '';
    let after = '';
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      before += flat[c];
      after += c === idx ? ch : flat[c];
    }
    const delta = lineScore(after, ch) - lineScore(before, ch);
    if (delta > 0) total += delta;
  }
  return total;
}

function isWinAt(flat, idx, ch) {
  const x = idx % N;
  const y = (idx - x) / N;
  const dirs = [[1, 0], [0, 1], [1, 1], [1, -1]];
  for (const [dx, dy] of dirs) {
    let count = 1;
    for (const sign of [1, -1]) {
      let cx = x + dx * sign;
      let cy = y + dy * sign;
      while (cx >= 0 && cx < N && cy >= 0 && cy < N && flat[cy * N + cx] === ch) {
        count++;
        cx += dx * sign;
        cy += dy * sign;
      }
    }
    if (count >= 5) return true;
  }
  return false;
}

function centerDist(x, y) {
  return Math.abs(x - 7) + Math.abs(y - 7);
}

// 候选点：已有棋子周围 2 格内的空点，按“进攻 + 防守”启发式排序
function candidateMoves(flat, ch) {
  const opp = ch === 'X' ? 'O' : 'X';
  const near = new Uint8Array(N * N);
  let any = false;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      if (flat[y * N + x] === '.') continue;
      any = true;
      const y0 = Math.max(0, y - 2);
      const y1 = Math.min(N - 1, y + 2);
      const x0 = Math.max(0, x - 2);
      const x1 = Math.min(N - 1, x + 2);
      for (let ny = y0; ny <= y1; ny++) {
        for (let nx = x0; nx <= x1; nx++) {
          if (flat[ny * N + nx] === '.') near[ny * N + nx] = 1;
        }
      }
    }
  }
  if (!any) return [{ x: 7, y: 7, attack: ONE, defense: ONE, score: 1 }];
  const out = [];
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const idx = y * N + x;
      if (!near[idx]) continue;
      const attack = pointScore(flat, x, y, ch);
      const defense = pointScore(flat, x, y, opp);
      out.push({ x, y, attack, defense, score: attack + defense * 0.9 });
    }
  }
  if (!out.length) {
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        if (flat[y * N + x] === '.') out.push({ x, y, attack: 0, defense: 0, score: 0 });
      }
    }
  }
  out.sort((a, b) => b.score - a.score || centerDist(a.x, a.y) - centerDist(b.x, b.y) || a.y - b.y || a.x - b.x);
  return out;
}

function placeAt(flat, idx, ch) {
  return flat.slice(0, idx) + ch + flat.slice(idx + 1);
}

// 找所有能立刻连五的点（限候选点）
function winningPoints(flat, ch, moves) {
  const out = [];
  for (const m of moves) {
    const idx = m.y * N + m.x;
    if (flat[idx] !== '.') continue;
    if (pointScore(flat, m.x, m.y, ch) >= WIN_LINE * 0.9 || isWinAt(placeAt(flat, idx, ch), idx, ch)) {
      out.push(m);
    }
  }
  return out;
}

const TIMEOUT = { timeout: true };

function negamax(flat, side, depth, alpha, beta, deadline) {
  if (Date.now() > deadline) throw TIMEOUT;
  const opp = side === 'X' ? 'O' : 'X';
  const moves = candidateMoves(flat, side);
  if (!moves.length) return 0;
  const width = depth >= 3 ? 8 : 5;
  let best = -Infinity;
  let any = false;
  for (let i = 0; i < moves.length && i < width; i++) {
    if (Date.now() > deadline) throw TIMEOUT;
    any = true;
    const m = moves[i];
    const idx = m.y * N + m.x;
    const nf = placeAt(flat, idx, side);
    let val;
    if (isWinAt(nf, idx, side)) val = TERMINAL_WIN + depth * 1000;
    else if (depth <= 1) val = evaluate(nf, side);
    else val = -negamax(nf, opp, depth - 1, -beta, -alpha, deadline);
    if (val > best) best = val;
    if (best > alpha) alpha = best;
    if (alpha >= beta) break;
  }
  return any ? best : 0;
}

function searchRoot(flat, me, depth, widthRoot, deadline) {
  const opp = me === 'X' ? 'O' : 'X';
  const moves = candidateMoves(flat, me).slice(0, widthRoot);
  const results = [];
  for (const m of moves) {
    if (Date.now() > deadline) throw TIMEOUT;
    const idx = m.y * N + m.x;
    const nf = placeAt(flat, idx, me);
    let value;
    if (isWinAt(nf, idx, me)) value = TERMINAL_WIN;
    else if (depth <= 1) value = evaluate(nf, me);
    else value = -negamax(nf, opp, depth - 1, -Infinity, Infinity, deadline);
    results.push({ ...m, value });
  }
  results.sort((a, b) => b.value - a.value || b.score - a.score);
  return results;
}

function dirTags(dirs, kind) {
  const tags = [];
  let win = 0;
  let openFour = 0;
  let four = 0;
  let openThree = 0;
  for (const d of dirs) {
    if (d >= WIN_LINE * 0.9) win++;
    else if (d >= OPEN_FOUR * 0.9) openFour++;
    else if (d >= FOUR * 0.9) four++;
    else if (d >= OPEN_THREE * 0.9) openThree++;
  }
  if (kind === 'attack') {
    if (win) tags.push('直接连五');
    if (openFour) tags.push('成活四');
    if (four) tags.push('成冲四');
    if (openThree >= 2) tags.push('双活三');
    else if (openThree) tags.push('成活三');
    if ((four || openFour) && openThree) tags.push('四三');
  } else {
    if (win) tags.push('挡对方连五');
    if (openFour) tags.push('挡对方活四');
    else if (four) tags.push('挡对方冲四');
    if (openThree >= 2) tags.push('挡对方双三');
    else if (openThree) tags.push('挡对方活三');
  }
  return tags;
}

function describeMove(flat, m, me, opp) {
  const idx = m.y * N + m.x;
  const atk = pointBreakdown(flat, m.x, m.y, me);
  if (atk.dirs.some((d) => d >= WIN_LINE * 0.9)) return '直接连五';
  const def = pointBreakdown(flat, m.x, m.y, opp);
  const at = dirTags(atk.dirs, 'attack');
  const dt = dirTags(def.dirs, 'defense');
  const tags = [...at, ...dt].filter(Boolean);
  if (!tags.length) {
    if (m.attack >= FOUR * 0.9) tags.push('成冲四');
    else if (m.attack >= OPEN_THREE * 0.9) tags.push('成活三');
    else if (m.defense >= OPEN_THREE * 0.9) tags.push('挡对方活三');
    else if (m.attack >= OPEN_TWO * 0.9) tags.push('活二');
  }
  return tags.join('+');
}

/**
 * 分析局面：返回推荐点、候选列表与简短中文理由。
 * 注意：不修改任何外部状态；最终落子由 AI 调用 game(move) 决定。
 */
export function analyzePosition(board, aiColor, options = {}) {
  const timeMs = Math.max(20, Math.min(2000, Number(options.timeMs) || 800));
  const maxCandidates = Math.max(1, Math.min(8, Number(options.candidates) || 4));
  const me = STONE[aiColor] || 'X';
  const opp = me === 'X' ? 'O' : 'X';
  const flat = board.join('');
  if (!flat.includes('.')) return null;

  const start = Date.now();
  const deadline = start + timeMs;
  const moves = candidateMoves(flat, me);
  let mode = 'search';
  let ranked = null;
  let depth = 0;
  let vcf = null;

  // 1) 自己能直接连五：直接推荐
  const myWins = winningPoints(flat, me, moves);
  if (myWins.length) {
    myWins.sort((a, b) => b.score - a.score || centerDist(a.x, a.y) - centerDist(b.x, b.y));
    const pick = myWins[0];
    ranked = [{ ...pick, value: TERMINAL_WIN, reason: '直接连五' }];
    mode = 'win';
  }

  // 2) 对方下一步能直接连五：必须挡（优先挡的同时自己收益最高）
  if (!ranked) {
    const oppWins = winningPoints(flat, opp, moves);
    if (oppWins.length) {
      oppWins.sort((a, b) => b.attack - a.attack || b.score - a.score);
      const pick = oppWins[0];
      ranked = [{ ...pick, value: 0, reason: describeMove(flat, pick, me, opp) || '挡对方连五' }];
      mode = 'block';
    }
  }

  // 2.5) 自己 VCF（连续冲四必胜）
  if (!ranked) {
    const vcfBudget = Math.max(60, Math.min(500, Math.floor(timeMs * 0.45)));
    const res = vcfSearchFlat(flat, me, { maxDepth: 15, timeMs: vcfBudget });
    if (res.seq && res.seq.length) {
      const [vx, vy] = res.seq[0];
      vcf = res.seq;
      ranked = [{
        x: vx, y: vy, value: TERMINAL_WIN,
        reason: `VCF 必胜（${res.seq.length} 步连续冲四）`,
      }];
      mode = 'vcf';
    }
  }

  // 2.6) 对手 VCF：找能破坏其连续冲四的点
  if (!ranked) {
    const remain = deadline - Date.now();
    if (remain > 80) {
      const def = findVcfDisruptFlat(flat, opp, me, {
        maxDepth: 12,
        timeMs: Math.max(60, Math.min(180, Math.floor(remain * 0.35))),
        testMs: 60,
        maxPoints: 6,
        totalMs: Math.max(80, Math.min(320, Math.floor(remain * 0.45))),
      });
      if (def.points.length) {
        ranked = def.points.map((p) => ({
          x: p.x, y: p.y, value: 1,
          reason: '破坏对手 VCF 连续冲四',
        }));
        mode = 'vcf-def';
      }
    }
  }

  // 3) 浅层搜索（迭代加深 2 → 4 层，超时用已完成的结果）
  if (!ranked) {
    let best = null;
    for (const d of [2, 4]) {
      try {
        const res = searchRoot(flat, me, d, 10, deadline);
        if (res.length) {
          best = res;
          depth = d;
        }
        if (Date.now() > deadline) break;
      } catch (e) {
        if (e !== TIMEOUT) throw e;
        break;
      }
    }
    if (!best) {
      // 兜底：直接用启发式排序
      best = moves.slice(0, 10).map((m) => ({ ...m, value: m.score }));
      best.sort((a, b) => b.value - a.value);
    }
    ranked = best;
  }

  const candidates = [];
  const used = new Set();
  for (const m of ranked) {
    if (candidates.length >= maxCandidates) break;
    const key = m.y * N + m.x;
    if (used.has(key)) continue;
    used.add(key);
    const reason = m.reason || describeMove(flat, m, me, opp);
    candidates.push({
      x: m.x, y: m.y, label: coordLabel(m.x, m.y),
      value: Number.isFinite(m.value) ? Math.round(m.value) : null,
      attack: Math.round(m.attack || 0),
      defense: Math.round(m.defense || 0),
      reason,
    });
  }
  const best = candidates[0];
  return {
    best, candidates, mode, depth, vcf,
    ms: Date.now() - start,
  };
}

/**
 * 给 AI 看的候选摘要（纯文本）。
 */
export function engineBrief(board, aiColor, options = {}) {
  const r = analyzePosition(board, aiColor, options);
  if (!r || !r.best) return '';
  const top = r.candidates;
  const fmt = (c) => `${c.label}（x=${c.x}, y=${c.y}${c.reason ? `，${c.reason}` : ''}）`;
  const lines = [];
  if (r.mode === 'win') {
    lines.push(`【引擎提示】你已经可以直接连五：${fmt(top[0])}。建议直接 game(action:"move", x:${top[0].x}, y:${top[0].y}) 拿下。`);
    return lines.join('\n');
  }
  if (r.mode === 'block') {
    lines.push(`【引擎提示】对方下一步能直接连五，推荐先挡：${fmt(top[0])}。`);
  } else if (r.mode === 'vcf') {
    lines.push(`【引擎提示】发现 VCF（连续冲四必胜，约 ${r.vcf.length} 步）：先下 ${fmt(top[0])}，后面按连续冲四走即可。`);
  } else if (r.mode === 'vcf-def') {
    lines.push(`【引擎提示】对手有 VCF（连续冲四）威胁，推荐先破坏：${fmt(top[0])}。`);
  } else {
    lines.push(`【引擎候选 · 仅供参考，最终下哪由你决定】推荐：${fmt(top[0])}。`);
  }
  if (top.length > 1) {
    lines.push(`备选：${top.slice(1).map(fmt).join('、')}。`);
  }
  lines.push('点此直接调用 game(action:"move", x, y) 落子；可以选推荐点，也可以按你的判断另选一个点（x=列 0-14，y=行 0-14）。');
  return lines.join('\n');
}

export const ENGINE_SIZE = N;
export const ENGINE_LETTERS = LETTERS;
export const ENGINE_OTHER = otherColor;
