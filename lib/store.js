import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export function emptyState() {
  return {
    version: 1,
    rev: 0,
    sessionId: null,
    retiredSessionIds: [],
    game: null,
    record: { ai: 0, player: 0, draw: 0 },
    chat: [],
    history: [],
  };
}

export function normalizeState(raw) {
  const s = emptyState();
  if (!raw || typeof raw !== 'object') return s;
  s.rev = Number.isFinite(raw.rev) ? raw.rev : 0;
  s.sessionId = typeof raw.sessionId === 'string' ? raw.sessionId : null;
  s.retiredSessionIds = Array.isArray(raw.retiredSessionIds)
    ? raw.retiredSessionIds.filter((id) => typeof id === 'string' && id)
    : [];
  if (raw.record && typeof raw.record === 'object') {
    s.record.ai = Number.isFinite(raw.record.ai) ? raw.record.ai : 0;
    s.record.player = Number.isFinite(raw.record.player) ? raw.record.player : 0;
    s.record.draw = Number.isFinite(raw.record.draw) ? raw.record.draw : 0;
  }
  if (Array.isArray(raw.chat)) s.chat = raw.chat.filter((m) => m && typeof m === 'object').slice(-200);
  if (Array.isArray(raw.history)) s.history = raw.history.filter((h) => h && typeof h === 'object' && Array.isArray(h.moves)).slice(-50);
  if (raw.game && typeof raw.game === 'object' && Array.isArray(raw.game.board)) {
    s.game = raw.game;
  }
  return s;
}

export function defaultDataDir() {
  return path.join(os.homedir(), '.dsh', 'games');
}

export function loadState(file) {
  try {
    return normalizeState(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    return emptyState();
  }
}

export function saveState(file, state) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}
