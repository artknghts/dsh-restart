const fs = require('fs');
const p = 'index.js';
let s = fs.readFileSync(p, 'utf8');

// 1) import usageReport
s = s.replace(
  "} from './lib/pending.mjs';",
  "} from './lib/pending.mjs';\nimport { usageReport } from './lib/usage.mjs';"
);

// 2) 新增 usage 路由（放在 registerOpenDirRoute 之前）
const marker = "function registerOpenDirRoute(ctx) {";
const route = `// 0.9.8：用量估算接口。面板靠它把「每轮估算」从固定值换成会话日志里的真实用量。
// 读的是最近写过的那份 session.v4.jsonl.zstd（单机单用户 = 当前会话），结果缓存 30 秒，别每次刷新都解压 4MB。
function registerUsageRoute(ctx) {
  const ROUTE_PATH = '/dsh-restart/usage';
  let cache = { at: 0, key: '', data: null };
  const handler = (req, res) => {
    const send = (code, obj) => {
      try {
        res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify(obj));
      } catch {}
    };
    const origin = req && req.headers ? req.headers.origin : undefined;
    if (origin && !/^https?:\\/\\/(127\\.0\\.0\\.1|localhost)(:\\d+)?$/.test(origin)) return send(403, { error: 'origin not allowed' });
    if (String((req && req.method) || 'GET').toUpperCase() !== 'GET') return send(405, { error: 'method not allowed' });
    let sessionId = '';
    try {
      const u = new URL(String(req.url || ''), 'http://127.0.0.1');
      sessionId = u.searchParams.get('session') || '';
    } catch {}
    const cfg = readConfig();
    const key = sessionId + '|' + cfg.usageRounds + '|' + cfg.priceInputPerM + '|' + cfg.priceCacheReadPerM + '|' + cfg.priceOutputPerM;
    const now = Date.now();
    if (cache.data && cache.key === key && now - cache.at < 30000) return send(200, cache.data);
    let r;
    try { r = usageReport(cfg, sessionId); } catch (e) { r = { ok: false, why: (e && e.message) || String(e) }; }
    cache = { at: now, key, data: r };
    log('用量估算：ok=' + r.ok + (r.ok ? '，轮数=' + (r.avg ? r.avg.rounds : 0) + '，平均 ' + (r.avgYuan || 0) + ' 元/轮' : '，' + (r.why || '')));
    return send(r.ok ? 200 : 500, r);
  };
  const attempt = (n) => {
    try {
      const ws = ctx.get && ctx.get('webServer');
      if (ws && typeof ws.register === 'function') {
        const route = { kind: 'exact', path: ROUTE_PATH, handler };
        try {
          if (typeof ctx.effect === 'function') ctx.effect(() => ws.register(route));
          else ws.register(route);
          log('已注册用量估算接口 ' + ROUTE_PATH);
          return;
        } catch (e) { log('注册用量估算接口失败：' + (e && e.message ? e.message : e)); return; }
      }
    } catch (e) { log('取 webServer 出错（usage）：' + (e && e.message ? e.message : e)); }
    if (n < 20) setTimeout(() => attempt(n + 1), 1500);
    else log('用量估算接口放弃注册：webServer 一直不可用');
  };
  attempt(0);
}

`;
if (!s.includes(marker)) throw new Error('marker not found');
s = s.replace(marker, route + marker);

// 3) apply() 里注册
s = s.replace("  registerScriptConfigRoute(ctx);", "  registerScriptConfigRoute(ctx);\n  registerUsageRoute(ctx);");

fs.writeFileSync(p, s);
console.log('ok, length', s.length);
