import { createGames } from './lib/games.js';
import { createTools } from './lib/tools.js';
import { createServerController } from './lib/server.js';

export const name = 'dsh-games';
export const inject = ['tools'];

export function apply(ctx, config = {}) {
  const log = (...args) => {
    try { console.error('[dsh-games]', ...args); } catch {}
  };
  const games = createGames({ ctx, config, log });
  const port = config.port ?? 7788;
  const host = config.host || '0.0.0.0';
  const publicUrl = config.publicUrl || '';
  const idleMinutes = Number(config.idleMinutes) > 0 ? Number(config.idleMinutes) : 15;
  const serverCtl = createServerController(games, { port, host, publicUrl, log, idleMs: idleMinutes * 60 * 1000 });
  games.attachServer(serverCtl);

  ctx.effect(() => () => {
    try { serverCtl.close('dispose'); } catch {}
  });

  for (const tool of createTools(games)) {
    ctx.effect(() => ctx.tools.register(tool));
  }

  // 启动后清理标记为废弃的会话（停用 + 归档 + 摘出工作区 + 删文件，不备份）
  setTimeout(() => {
    games.sweepRetiredSessions().catch((e) => log('sweep retired session failed', e));
  }, 1000);
}
