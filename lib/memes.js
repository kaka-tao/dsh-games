import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BUNDLED_PACK = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..', 'memes', 'dafeiyu-001',
);

export function findMemePack(config = {}) {
  const candidates = [];
  if (config.memePack) candidates.push(config.memePack);
  candidates.push(BUNDLED_PACK);
  for (const c of candidates) {
    try {
      if (fs.statSync(c).isDirectory()) return c;
    } catch {}
  }
  return null;
}

function scanMemes(dir, rel = '') {
  const out = [];
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const childRel = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      out.push(...scanMemes(path.join(dir, e.name), childRel));
    } else if (/\.(jpe?g|png|gif|webp)$/i.test(e.name)) {
      out.push({
        path: childRel.replace(/\\/g, '/'),
        tag: rel.split('/').pop() || '',
        caption: e.name.replace(/\.[^.]+$/, ''),
        keywords: '',
      });
    }
  }
  return out;
}

export function loadMemes(packDir) {
  if (!packDir) return [];
  const list = [];
  const jsonFile = path.join(packDir, 'memes.json');
  if (fs.existsSync(jsonFile)) {
    try {
      const rows = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
      if (Array.isArray(rows)) {
        for (const r of rows) {
          list.push({
            path: String(r.path || '').replace(/\\/g, '/'),
            tag: r.tag || '',
            caption: r.caption || '',
            keywords: r.keywords || '',
          });
        }
      }
    } catch {}
  }
  const dbFile = path.join(packDir, 'index.db');
  if (list.length === 0 && fs.existsSync(dbFile)) {
    try {
      const { DatabaseSync } = requireSqlite();
      if (DatabaseSync) {
        const db = new DatabaseSync(dbFile, { readOnly: true });
        try {
          const rows = db.prepare('SELECT path, tag, file_name, caption, keywords FROM memes ORDER BY path').all();
          for (const r of rows) {
            list.push({
              path: String(r.path).replace(/\\/g, '/'),
              tag: r.tag || '',
              caption: r.caption || '',
              keywords: r.keywords || '',
            });
          }
        } finally {
          db.close();
        }
      }
    } catch {}
  }
  if (list.length === 0) {
    for (const m of scanMemes(path.join(packDir, 'memes'), 'memes')) list.push(m);
  }
  return list.filter((m) => {
    try {
      return fs.statSync(path.join(packDir, m.path)).isFile();
    } catch {
      return false;
    }
  });
}

let sqliteModule;
function requireSqlite() {
  if (sqliteModule !== undefined) return sqliteModule;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    sqliteModule = process.getBuiltinModule ? process.getBuiltinModule('node:sqlite') : null;
  } catch {
    sqliteModule = null;
  }
  return sqliteModule || {};
}

export function pickMeme(memes, options = {}) {
  if (!memes.length) return null;
  const idx = Number(options.index);
  if (Number.isInteger(idx) && idx >= 1 && idx <= memes.length) return memes[idx - 1];
  const query = String(options.query || '').trim().toLowerCase();
  if (query) {
    const hits = memes.filter((m) =>
      `${m.tag} ${m.caption} ${m.keywords} ${m.path}`.toLowerCase().includes(query),
    );
    if (hits.length) return hits[Math.floor(Math.random() * hits.length)];
    return null;
  }
  return memes[Math.floor(Math.random() * memes.length)];
}

export function memeListText(memes) {
  if (!memes.length) return '表情包库为空。';
  return memes
    .map((m, i) => `${i + 1}. [${m.tag}] ${m.caption || m.path}`)
    .join('\n');
}
