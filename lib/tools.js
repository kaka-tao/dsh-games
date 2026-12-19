const TEXT_OUTPUT = {
  schema: { type: 'string' },
  render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : String(value ?? '') }],
};

const ACTIONS = ['open', 'close', 'new', 'wait', 'move', 'view', 'undo', 'history', 'say', 'think', 'meme', 'memes'];

const DESCRIPTION =
  '五子棋（15×15，五子连珠）和游戏内聊天。页面端口默认关闭：每次开启前必须先征得玩家同意（先问玩家，明确同意后再 open 并带 confirm=true），把返回的页面地址发给玩家；默认监听 0.0.0.0，本机、同 Wi-Fi 手机/局域网、云服务器公网都能用（公网需安全组/防火墙放行端口）；玩家不玩了可 close；15 分钟无操作自动关。用 action 选操作：' +
  'open(必须先征得玩家同意并带 confirm=true，打开端口并返回本机/局域网/公网页面地址) / close(关闭端口，游戏进度保留) / ' +
  'new(开新局，first=player|ai 谁执黑先手，默认 player) / ' +
  'wait(等玩家动作，长轮询，timeout_ms 默认 180000（3 分钟）；落子事件带坐标 x,y；返回会附本地引擎候选点；玩家页面断开或浏览器关闭时返回“玩家现在不在”) / ' +
  'move(落子并自动等玩家下一步：x 列 0-14=A-O，y 行 0-14=1-15；可同时带 say/think/meme 说话/心里话/表情包；返回带引擎候选，最终下哪由你决定) / ' +
  'view(看完整局面，只在不确定时用) / ' +
  'undo(回应悔棋，accept=true|false) / ' +
  'history(查对局记录，index 可选 1=最近一局) / ' +
  'say(聊天，text) / think(心里话，text) / ' +
  'meme(发表情，query 关键词或 index 编号) / memes(列表情包)。';

export function createTools(games) {
  return [
    {
      name: 'game',
      description: DESCRIPTION,
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ACTIONS, description: '操作' },
          confirm: { type: 'boolean', description: 'open: 每次打开前都必须先问玩家并得到同意，玩家确认后传 true' },
          first: { type: 'string', enum: ['player', 'ai'], description: 'new: 谁执黑先手' },
          x: { type: 'integer', description: 'move: 列 0-14（A-O）' },
          y: { type: 'integer', description: 'move: 行 0-14（1-15）' },
          accept: { type: 'boolean', description: 'undo: true=同意悔棋' },
          timeout_ms: { type: 'integer', description: 'wait/move: 最长等待毫秒，默认 180000（3 分钟）' },
          index: { type: 'integer', description: 'history/meme: 可选编号' },
          text: { type: 'string', description: 'say/think: 内容' },
          query: { type: 'string', description: 'meme: 关键词' },
          say: { type: 'string', description: 'move: 落子时顺带说的话（可选）' },
          think: { type: 'string', description: 'move: 落子时的心里话（可选）' },
          meme: { type: 'string', description: 'move: 落子时顺带发表情包（关键词或编号，可选）' },
        },
        required: ['action'],
      },
      output: TEXT_OUTPUT,
      execute: (args, exec) => games.toolGame(args, exec),
    },
  ];
}
