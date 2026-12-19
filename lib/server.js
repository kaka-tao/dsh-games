import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PAGE_FILE = path.join(HERE, 'page.html');

const MIME = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
  '.gif': 'image/gif', '.webp': 'image/webp',
};

function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 64 * 1024) { req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch {
        resolve({});
      }
    });
    req.on('error', () => resolve({}));
  });
}

function serveMeme(res, root, rel) {
  if (!root) { res.writeHead(404); res.end('no meme pack'); return; }
  let full;
  try {
    full = path.resolve(root, rel);
  } catch { res.writeHead(400); res.end(); return; }
  const rootAbs = path.resolve(root);
  if (full !== rootAbs && !full.startsWith(rootAbs + path.sep)) { res.writeHead(403); res.end(); return; }
  fs.readFile(full, (err, data) => {
    if (err) { res.writeHead(404); res.end('not found'); return; }
    const type = MIME[path.extname(full).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, { 'content-type': type, 'cache-control': 'public, max-age=3600', 'content-length': data.length });
    res.end(data);
  });
}

export function startServer(games, { port = 7788, host = '0.0.0.0', log = (...a) => console.error('[dsh-games]', ...a) } = {}) {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      const p = url.pathname;
      try { games.pageSeen?.(); } catch {}
      if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
        let pageHtml = '';
        try {
          pageHtml = fs.readFileSync(PAGE_FILE, 'utf8');
        } catch (e) {
          log('page.html missing', e);
          res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
          res.end('page.html missing');
          return;
        }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        res.end(pageHtml);
        return;
      }
      if (req.method === 'GET' && p === '/api/state') {
        sendJson(res, 200, games.pageState());
        return;
      }
      if (req.method === 'GET' && p === '/api/history') {
        sendJson(res, 200, { history: games.historyState() });
        return;
      }
      if (req.method === 'POST' && p.startsWith('/api/')) {
        const body = await readBody(req);
        let result;
        if (p === '/api/new') {
          const first = body.first === 'ai' ? 'ai' : 'player';
          games.newGame(first, { from: 'page' });
          result = { ok: true };
        } else if (p === '/api/move') {
          result = games.playerMove(Number(body.x), Number(body.y));
        } else if (p === '/api/chat') {
          result = games.playerChat(String(body.text ?? ''));
        } else if (p === '/api/chat/clear') {
          result = games.clearChat();
        } else if (p === '/api/history/clear') {
          result = { ...games.clearHistory(), history: games.historyState() };
        } else if (p === '/api/undo') {
          result = games.requestUndo();
        } else {
          sendJson(res, 404, { ok: false, error: 'not found' });
          return;
        }
        sendJson(res, 200, { ...result, state: games.pageState() });
        return;
      }
      if (req.method === 'GET' && p.startsWith('/meme/')) {
        let rel;
        try { rel = decodeURIComponent(p.slice('/meme/'.length)); } catch { res.writeHead(400); res.end(); return; }
        serveMeme(res, games.memePackDir, rel);
        return;
      }
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('not found');
    } catch (e) {
      log('request error', e);
      try {
        res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'server error' }));
      } catch {}
    }
  });

  server.on('error', (e) => log('server error', e));
  server.listen(port, host, () => {
    log(`listening on http://${host}:${port} (page: ${games.url()})`);
  });

  return server;
}

/**
 * 按需端口控制器：默认不监听；open() 时默认监听 0.0.0.0（本机/局域网手机/云服务器公网均可访问，
 * 公网需安全组/防火墙放行，也可配置 publicUrl 展示公网地址）。
 * 空闲计时（idleMs 默认 15 分钟）只在游戏有“操作”时由 games.touch() → touch() 重置；
 * 页面轮询 /api/state 不算操作。close() 后游戏进度保留，下次 open() 可继续。
 */
export function createServerController(games, opts = {}) {
  const port = Number(opts.port) || 7788;
  const host = opts.host || '0.0.0.0';
  const publicUrl = opts.publicUrl ? String(opts.publicUrl) : '';
  const log = opts.log || (() => {});
  const rawIdle = Number(opts.idleMs);
  const idleMs = Number.isFinite(rawIdle) && rawIdle > 0 ? rawIdle : 15 * 60 * 1000;
  const idleMinutes = Math.round((idleMs / 60000) * 100) / 100;

  let server = null;
  let opening = null;
  let idleTimer = null;
  let lastActivity = 0;

  function lanAddresses() {
    const out = [];
    try {
      const ifaces = os.networkInterfaces();
      for (const name of Object.keys(ifaces)) {
        for (const info of ifaces[name] || []) {
          if (info && info.family === 'IPv4' && !info.internal) out.push(info.address);
        }
      }
    } catch {}
    return out;
  }

  // 页面地址列表：本机 + 局域网（手机同一 Wi-Fi）+ 可选公网地址（config.publicUrl）。
  function addresses() {
    const list = [{ kind: 'local', label: '本机', url: `http://127.0.0.1:${port}/` }];
    const acceptAll = host === '0.0.0.0' || host === '::';
    for (const ip of lanAddresses()) {
      if (acceptAll || ip === host) list.push({ kind: 'lan', label: '手机/局域网（同一 Wi-Fi）', url: `http://${ip}:${port}/` });
    }
    if (publicUrl) list.push({ kind: 'public', label: '公网', url: publicUrl });
    return list;
  }

  function address() {
    const list = addresses();
    return (list.find((a) => a.kind === 'public') || list.find((a) => a.kind === 'lan') || list[0]).url;
  }

  function clearIdle() {
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  }

  function armIdle() {
    lastActivity = Date.now();
    if (!server) return;
    clearIdle();
    idleTimer = setTimeout(() => {
      log(`空闲 ${idleMinutes} 分钟无访问，自动关闭端口 ${port}`);
      close('idle');
    }, idleMs);
    if (idleTimer.unref) idleTimer.unref();
  }

  // 游戏内有操作（落子/聊天/悔棋/开新局/绑定等状态变化）时由 games.touch() 调用，重置空闲计时。
  function touch() {
    if (server) armIdle();
  }

  function close(reason = 'manual') {
    clearIdle();
    const s = server;
    server = null;
    if (s) {
      try { s.closeAllConnections?.(); } catch {}
      try { s.close(); } catch {}
      log(`端口 ${port} 已关闭（${reason}）`);
    }
    try { games.onServerClose?.(reason); } catch {}
    return { ok: true, open: false, reason, url: address(), addresses: addresses(), idleMinutes };
  }

  function open() {
    if (server) {
      armIdle();
      return Promise.resolve({ ok: true, alreadyOpen: true, url: address(), addresses: addresses(), host, port, idleMinutes });
    }
    if (opening) return opening;
    opening = new Promise((resolve) => {
      let settled = false;
      const done = (ok, error) => {
        if (settled) return;
        settled = true;
        opening = null;
        if (ok) {
          server = s;
          armIdle();
          resolve({ ok: true, alreadyOpen: false, url: address(), addresses: addresses(), host, port, idleMinutes });
        } else {
          try { s.close(); } catch {}
          resolve({ ok: false, error, url: address(), addresses: addresses(), host, port, idleMinutes });
        }
      };
      let s;
      try {
        s = startServer(games, { port, host, log });
      } catch (e) {
        opening = null;
        resolve({ ok: false, error: `端口打开失败：${e?.message || e}`, url: address(), addresses: addresses(), host, port, idleMinutes });
        return;
      }
      s.once('listening', () => done(true));
      s.once('error', (e) => done(false, `端口 ${port} 打开失败：${e?.message || e}`));
    });
    return opening;
  }

  function status() {
    return {
      open: Boolean(server),
      url: address(),
      addresses: addresses(),
      host,
      port,
      idleMinutes,
      lastActivity: lastActivity ? new Date(lastActivity).toISOString() : null,
    };
  }

  return { open, close, status, touch, address, addresses, url: address };
}
