export const SIZE = 15;
export const LETTERS = 'ABCDEFGHIJKLMNO';
export const STONE = { black: 'X', white: 'O' };

export function createBoard() {
  return Array.from({ length: SIZE }, () => '.'.repeat(SIZE));
}

export function coordLabel(x, y) {
  return `${LETTERS[x]}${y + 1}`;
}

export function colorName(color) {
  return color === 'black' ? '黑' : '白';
}

export function otherColor(color) {
  return color === 'black' ? 'white' : 'black';
}

export function inBounds(x, y) {
  return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && x < SIZE && y >= 0 && y < SIZE;
}

// 只写棋盘，不动 moves —— 重建棋盘时必须用它（placeStone 会 push moves，遍历 moves 时再 push 会无限循环）
function writeStone(game, x, y, color) {
  const ch = STONE[color];
  const row = game.board[y];
  game.board[y] = row.slice(0, x) + ch + row.slice(x + 1);
  game.lastMove = { x, y, color };
}

export function placeStone(game, x, y, color) {
  writeStone(game, x, y, color);
  game.moves.push({ x, y, color });
}

export function rebuildBoard(game) {
  game.board = createBoard();
  for (const m of game.moves) writeStone(game, m.x, m.y, m.color);
  game.lastMove = game.moves.length ? { ...game.moves[game.moves.length - 1] } : null;
}

export function checkWin(board, x, y, color) {
  const ch = STONE[color];
  const dirs = [[1, 0], [0, 1], [1, 1], [1, -1]];
  for (const [dx, dy] of dirs) {
    let count = 1;
    for (const sign of [1, -1]) {
      let cx = x + dx * sign;
      let cy = y + dy * sign;
      while (cx >= 0 && cx < SIZE && cy >= 0 && cy < SIZE && board[cy][cx] === ch) {
        count++;
        cx += dx * sign;
        cy += dy * sign;
      }
    }
    if (count >= 5) return true;
  }
  return false;
}

export function isFull(board) {
  return !board.some((row) => row.includes('.'));
}

export function boardText(game) {
  const lines = ['   ABCDEFGHIJKLMNO'];
  for (let y = 0; y < SIZE; y++) {
    lines.push(`${String(y + 1).padStart(2, ' ')} ${game.board[y]}`);
  }
  const last = game.lastMove
    ? `上一手 ${coordLabel(game.lastMove.x, game.lastMove.y)}（x=${game.lastMove.x}, y=${game.lastMove.y}）${colorName(game.lastMove.color)}`
    : '尚无落子';
  lines.push(`X=黑 O=白 ${last}`);
  return lines.join('\n');
}
