// 用量估算（0.9.8）：从 DSH 会话日志里读每轮真实的 token 用量，按填的单价折算成钱。
// 只是为了把「每轮估算」从拍脑袋的固定值换成有出处的数字——它仍然是估算，不是账单。
//
// 会话日志：$DSH_HOME/sessions/<工作区>/<会话>/session.v4.jsonl.zstd
// 每行一条记录；本模块只认 assistant/message 里的 data.message.usage：
//   { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, totalTokens }
// 同一个 turn 里的多条 assistant 消息（多步）按 turn 累加，算作一轮。
import { readdirSync, statSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { dshHome } from './pending.mjs';

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const MAX_FILE_BYTES = 64 * 1024 * 1024;

const zstd = (() => {
  try { return createRequire(import.meta.url)('node:zlib'); } catch { return null; }
})();

function listSessionLogs() {
  const out = [];
  const root = join(dshHome(), 'sessions');
  let workspaces = [];
  try { workspaces = readdirSync(root); } catch { return out; }
  for (const w of workspaces) {
    const wp = join(root, w);
    let sessions = [];
    try { if (!statSync(wp).isDirectory()) continue; sessions = readdirSync(wp); } catch { continue; }
    for (const s of sessions) {
      const sp = join(wp, s);
      for (const f of ['session.v4.jsonl.zstd', 'session.jsonl.zstd']) {
        const p = join(sp, f);
        try {
          const st = statSync(p);
          if (st.isFile()) { out.push({ file: p, mtime: st.mtimeMs, size: st.size }); break; }
        } catch {}
      }
    }
  }
  return out;
}

// 最近写过的那份会话日志 = 当前正在用的会话（单机单用户足够用）。
export function newestSessionLog() {
  const list = listSessionLogs();
  if (!list.length) return '';
  list.sort((a, b) => b.mtime - a.mtime);
  return list[0].file;
}

export function findSessionLog(sessionId) {
  if (!sessionId) return '';
  for (const it of listSessionLogs()) {
    if (it.file.includes(sessionId)) return it.file;
  }
  return '';
}

function decompressAll(file) {
  if (!zstd || typeof zstd.zstdDecompressSync !== 'function') return [];
  let buf;
  try {
    const size = statSync(file).size;
    if (size > MAX_FILE_BYTES) return [];
    buf = readFileSync(file);
  } catch { return []; }
  const offs = [];
  for (let i = buf.indexOf(ZSTD_MAGIC, 0); i !== -1; i = buf.indexOf(ZSTD_MAGIC, i + 4)) offs.push(i);
  const texts = [];
  for (let k = 0; k < offs.length; k++) {
    const end = k + 1 < offs.length ? offs[k + 1] : buf.length;
    try { texts.push(zstd.zstdDecompressSync(buf.subarray(offs[k], end)).toString('utf8')); } catch {}
  }
  return texts;
}

// 把日志里每轮的 token 用量聚合出来，返回最近 limit 轮（按 turn 升序）。
export function readRounds(file, limit = 5) {
  const turns = new Map();
  for (const text of decompressAll(file)) {
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      let j; try { j = JSON.parse(line); } catch { continue; }
      if (j.type !== 'assistant/message') continue;
      const u = j.data && (j.data.usage || (j.data.message && j.data.message.usage));
      if (!u) continue;
      const turn = j.data && Number.isFinite(j.data.turn) ? j.data.turn : -1;
      const cur = turns.get(turn) || { turn, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0 };
      cur.input += Number(u.inputTokens) || 0;
      cur.cacheRead += Number(u.cacheReadTokens) || 0;
      cur.cacheWrite += Number(u.cacheWriteTokens) || 0;
      cur.output += Number(u.outputTokens) || 0;
      cur.total += Number(u.totalTokens) || 0;
      turns.set(turn, cur);
    }
  }
  const arr = [...turns.values()].filter((x) => x.turn >= 0).sort((a, b) => a.turn - b.turn);
  return arr.slice(-Math.max(1, limit));
}

// 元 = (输入未命中 × 单价 + 缓存命中 × 单价 + 输出 × 单价) / 1e6
export function estimateYuan(u, prices) {
  const pi = Number(prices && prices.priceInputPerM) || 0;
  const pc = Number(prices && prices.priceCacheReadPerM) || 0;
  const po = Number(prices && prices.priceOutputPerM) || 0;
  if (!(pi > 0) && !(pc > 0) && !(po > 0)) return 0;
  const yuan = (u.input * pi + u.cacheRead * pc + u.output * po) / 1e6;
  return Math.round(yuan * 10000) / 10000;
}

export function averageOf(rounds) {
  const n = rounds.length || 1;
  const sum = rounds.reduce((a, r) => ({
    input: a.input + r.input, cacheRead: a.cacheRead + r.cacheRead,
    cacheWrite: a.cacheWrite + r.cacheWrite, output: a.output + r.output, total: a.total + r.total,
  }), { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0 });
  return {
    input: Math.round(sum.input / n), cacheRead: Math.round(sum.cacheRead / n),
    cacheWrite: Math.round(sum.cacheWrite / n), output: Math.round(sum.output / n),
    total: Math.round(sum.total / n), rounds: rounds.length,
  };
}

// 面板/面板接口用的一整套：挑日志 → 取最近 N 轮 → 每轮折元 → 平均。
export function usageReport(cfg, sessionId = '') {
  const limit = Math.max(1, Math.min(50, Number(cfg && cfg.usageRounds) || 5));
  const file = sessionId ? (findSessionLog(sessionId) || newestSessionLog()) : newestSessionLog();
  if (!file) return { ok: false, why: '没找到会话日志（sessions 目录为空或拿不到 zstd）' };
  const rounds = readRounds(file, limit).map((r) => ({ ...r, yuan: estimateYuan(r, cfg) }));
  const avg = averageOf(rounds);
  const prices = {
    priceInputPerM: Number(cfg && cfg.priceInputPerM) || 0,
    priceCacheReadPerM: Number(cfg && cfg.priceCacheReadPerM) || 0,
    priceOutputPerM: Number(cfg && cfg.priceOutputPerM) || 0,
  };
  const priceSet = prices.priceInputPerM > 0 || prices.priceCacheReadPerM > 0 || prices.priceOutputPerM > 0;
  return {
    ok: true,
    file,
    rounds,
    avg,
    avgYuan: priceSet ? estimateYuan(avg, prices) : 0,
    prices,
    priceSet,
    note: priceSet ? '按你填的单价折算，是估算不是账单' : '还没填单价，只显示 token 用量',
  };
}
