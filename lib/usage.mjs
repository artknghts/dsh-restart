// 用量估算（0.9.8 起）：从 DSH 会话日志里读每轮真实的 token 用量，按单价折算成钱。
// 0.10.0：单价改成「按模型 + 峰谷」——DeepSeek 官方表（元 / 百万 token，中文文档）：
//   deepseek-flash  峰 2 / 0.04 / 8    谷 1 / 0.02 / 4      （输入未命中 / 缓存命中 / 输出）
//   deepseek-v4-pro 峰 9 / 0.30 / 27   谷 4.5 / 0.15 / 13.5
//   峰时 = 北京时间周一至周五 9:00-12:00、14:00-18:00（官方还排除法定节假日，这里没有节假日表，只按周末算谷）。
// 会话日志：$DSH_HOME/sessions/<工作区>/<会话>/session.v4.jsonl.zstd
//   - assistant/message 里有 data.usage { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, totalTokens }
//   - request/header 里有 data.header.config.model，用来认当前基模。
import { readdirSync, statSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { dshHome, listHot, listCold } from './pending.mjs';

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const MAX_FILE_BYTES = 64 * 1024 * 1024;

const zstd = (() => {
  try { return createRequire(import.meta.url)('node:zlib'); } catch { return null; }
})();

// 官方价（元 / 百万 token）。键是 DSH 里会出现的模型名，别名归一到这里。
export const PRICE_BOOK = {
  'deepseek-flash': {
    label: 'DeepSeek Flash',
    peak: { input: 2, cacheRead: 0.04, output: 8 },
    off: { input: 1, cacheRead: 0.02, output: 4 },
  },
  'deepseek-v4-pro': {
    label: 'DeepSeek V4 Pro',
    peak: { input: 9, cacheRead: 0.3, output: 27 },
    off: { input: 4.5, cacheRead: 0.15, output: 13.5 },
  },
};
const MODEL_ALIASES = {
  'deepseek-v4-flash': 'deepseek-flash',
  'deepseek-v4-flash-vision-exp': 'deepseek-flash',
  'deepseek-chat': 'deepseek-flash',
  'deepseek-reasoner': 'deepseek-flash',
};

export function normalizeModel(name) {
  const m = String(name || '').trim().toLowerCase();
  if (!m) return '';
  return MODEL_ALIASES[m] || m;
}

// 中文价签（面板里给人看）
export function priceLabel(model) {
  const b = PRICE_BOOK[normalizeModel(model)];
  if (!b) return '';
  return '峰 ' + b.peak.input + ' / ' + b.peak.cacheRead + ' / ' + b.peak.output
    + '；谷 ' + b.off.input + ' / ' + b.off.cacheRead + ' / ' + b.off.output + '（元/百万 token，输入未命中/缓存命中/输出）';
}

// 北京时间（UTC+8）是不是峰时：周一到周五 9-12、14-18
export function isPeak(timeMs) {
  const t = Number(timeMs) || Date.now();
  const d = new Date(t + 8 * 3600 * 1000);
  const wd = d.getUTCDay();
  if (wd === 0 || wd === 6) return false;
  const h = d.getUTCHours() + d.getUTCMinutes() / 60;
  return (h >= 9 && h < 12) || (h >= 14 && h < 18);
}

function normPrices(p) {
  return {
    input: Number(p && p.input) || 0,
    cacheRead: Number(p && p.cacheRead) || 0,
    output: Number(p && p.output) || 0,
  };
}

// 每轮该用哪套价：DeepSeek 模型永远走官方表；手填的六个数只给「非 DeepSeek / 未知模型」用。
export function resolvePrices(cfg, model, extraBook) {
  const key = normalizeModel(model);
  const b = (extraBook && extraBook[key]) || PRICE_BOOK[key];
  if (b) return { source: 'official', peak: b.peak, off: b.off };
  if (cfg && cfg.pricingMode === 'manual') {
    return {
      source: 'manual',
      peak: normPrices({ input: cfg.peakInputPerM, cacheRead: cfg.peakCacheReadPerM, output: cfg.peakOutputPerM }),
      off: normPrices({ input: cfg.offPeakInputPerM, cacheRead: cfg.offPeakCacheReadPerM, output: cfg.offPeakOutputPerM }),
    };
  }
  return { source: 'unknown', peak: null, off: null };
}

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

export function* eachRecord(file) {
  for (const text of decompressAll(file)) {
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      let j; try { j = JSON.parse(line); } catch { continue; }
      yield j;
    }
  }
}

// 日志里最后一个 request/header 的 config.model = 当前基模
export function detectModel(file) {
  let model = '';
  for (const j of eachRecord(file)) {
    if (j.type === 'request/header') {
      const c = j.data && j.data.header && j.data.header.config;
      if (c && typeof c.model === 'string' && c.model.trim()) model = c.model.trim();
    }
  }
  return model;
}

// 把日志里每轮的 token 用量聚合出来，返回最近 limit 轮（按 turn 升序），带 time（该轮最后一条消息的时间）
export function readRounds(file, limit = 5) {
  const turns = new Map();
  let curModel = '';
  for (const j of eachRecord(file)) {
    if (j.type === 'request/header') {
      const c = j.data && j.data.header && j.data.header.config;
      if (c && typeof c.model === 'string' && c.model.trim()) curModel = c.model.trim();
      continue;
    }
    if (j.type !== 'assistant/message') continue;
    const u = j.data && (j.data.usage || (j.data.message && j.data.message.usage));
    if (!u) continue;
    const turn = j.data && Number.isFinite(j.data.turn) ? j.data.turn : -1;
    const cur = turns.get(turn) || { turn, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0, time: 0, model: '' };
    if (curModel) cur.model = curModel;
    cur.input += Number(u.inputTokens) || 0;
    cur.cacheRead += Number(u.cacheReadTokens) || 0;
    cur.cacheWrite += Number(u.cacheWriteTokens) || 0;
    cur.output += Number(u.outputTokens) || 0;
    cur.total += Number(u.totalTokens) || 0;
    const t = Number(j.time) || 0;
    if (t > cur.time) cur.time = t;
    turns.set(turn, cur);
  }
  const arr = [...turns.values()].filter((x) => x.turn >= 0).sort((a, b) => a.turn - b.turn);
  return arr.slice(-Math.max(1, limit));
}

// 元 = (输入未命中 × 单价 + 缓存命中 × 单价 + 输出 × 单价) / 1e6
export function estimateYuan(u, prices) {
  const p = normPrices(prices);
  if (!(p.input > 0) && !(p.cacheRead > 0) && !(p.output > 0)) return 0;
  const yuan = (u.input * p.input + u.cacheRead * p.cacheRead + u.output * p.output) / 1e6;
  return Math.round(yuan * 10000) / 10000;
}

// 手动模式可以自己划「低价时段」；没开或 auto 模式就按官方峰时算。
function inOffWindow(cfg, timeMs) {
  const toMin = (s) => { const a = String(s || '').split(':'); const h = Number(a[0]); const m = Number(a[1]); if (!Number.isFinite(h)) return NaN; return (h % 24) * 60 + (Number.isFinite(m) ? m : 0); };
  const a = toMin(cfg && cfg.offPeakStart);
  const b = toMin(cfg && cfg.offPeakEnd);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a === b) return false;
  const d = new Date((Number(timeMs) || Date.now()) + 8 * 3600 * 1000);
  const cur = d.getUTCHours() * 60 + d.getUTCMinutes();
  return a < b ? (cur >= a && cur < b) : (cur >= a || cur < b);
}
export function peakOf(cfg, timeMs) {
  if (cfg && cfg.pricingMode === 'manual' && cfg.offPeakEnabled === 'on') return !inOffWindow(cfg, timeMs);
  return isPeak(timeMs);
}
// 一轮按它自己的时间点选峰/谷价
export function roundCost(cfg, model, round, extraBook) {
  const r = resolvePrices(cfg, model, extraBook);
  const peak = peakOf(cfg, round && round.time);
  const p = peak ? r.peak : r.off;
  const yuan = estimateYuan(round, p);
  return { yuan, peak, source: r.source };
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

// 面板接口用的一整套：挑日志 → 认模型 → 取最近 N 轮 → 每轮按峰谷折元 → 平均
export function usageReport(cfg, sessionId = '', extraBook) {
  // 0.10.4：口径由 usageMode 决定——最近 N 轮 / 全部已记录轮 / 只用上一轮
  const mode = String((cfg && cfg.usageMode) || 'last5');
  const hard = Math.max(1, Math.min(50, Number(cfg && cfg.usageRounds) || 5));
  const limit = mode === 'average' ? 200 : mode === 'last1' ? 1 : hard;
  const file = sessionId ? (findSessionLog(sessionId) || newestSessionLog()) : newestSessionLog();
  if (!file) return { ok: false, why: '没找到会话日志（sessions 目录为空或拿不到 zstd）' };
  const model = detectModel(file);
  const rounds = readRounds(file, limit).map((r) => {
    const c = roundCost(cfg, model, r, extraBook);
    return { ...r, yuan: c.yuan, peak: c.peak };
  });
  const avg = averageOf(rounds);
  const p = resolvePrices(cfg, model, extraBook);
  const priceSet = p.source === 'manual' ? !!(p.peak.input || p.peak.cacheRead || p.peak.output || p.off.input || p.off.cacheRead || p.off.output) : p.source === 'official';
  let avgYuan = 0;
  if (priceSet) {
    avgYuan = Math.round((rounds.reduce((a, r) => a + r.yuan, 0) / Math.max(1, rounds.length)) * 10000) / 10000;
  }
  return {
    ok: true,
    file,
    model,
    modelKnown: p.source === 'official',
    priceSource: p.source,
    mode,
    rounds,
    avg,
    avgYuan,
    prices: p.peak ? { peak: p.peak, off: p.off } : null,
    priceSet,
    note: priceSet
      ? (p.source === 'official' ? '按官方价表（峰谷分开算）折算，是估算不是账单' : '按你填的峰谷单价折算，是估算不是账单')
      : (p.source === 'unknown' ? '认不出这个模型的官方价，勾「非 DeepSeek 模型」自己填，或先用 0.5 元/轮兜底' : '还没填单价，只显示 token 用量'),
  };
}


// 0.10.3：跨会话重新估计。接续文件（热备 + 冷备）里记着每轮写接续那一刻的 token 用量，
// 按时间排好逐条折算，返回「计算过程」给面板显示。没记 token 的老记录会标 why 跳过。
export function pendingCosts(cfg, extraBook) {
  let recs = [];
  try { recs = [...listHot(), ...listCold()]; } catch (e) { return { ok: false, why: '读接续目录失败：' + ((e && e.message) || e) }; }
  const rows = [];
  let skipped = 0;
  for (const r of recs) {
    const u = r && r.usage;
    if (!u) { skipped += 1; continue; }
    const at = Number(u.at) || Date.parse(r.createdAt || '') || 0;
    const model = String(u.model || r.model || '');
    const peak = typeof u.peak === 'boolean' ? u.peak : peakOf(cfg, at);
    const prices = resolvePrices(cfg, model, extraBook);
    const input = Number(u.input) || 0;
    const cacheRead = Number(u.cacheRead) || 0;
    const output = Number(u.output) || 0;
    const yuan = estimateYuan({ input, cacheRead, output }, peak ? prices.peak : prices.off);
    rows.push({
      id: String(r.sessionId || ''),
      at,
      model,
      priceSource: prices.source,
      peak,
      input,
      cacheRead,
      output,
      yuan: Math.round(yuan * 10000) / 10000,
    });
  }
  rows.sort((a, b) => a.at - b.at);
  const totalYuan = Math.round(rows.reduce((a, x) => a + x.yuan, 0) * 10000) / 10000;
  return {
    ok: true,
    count: rows.length,
    skipped,
    totalYuan,
    avgYuan: rows.length ? Math.round((totalYuan / rows.length) * 10000) / 10000 : 0,
    model: rows.length ? rows[rows.length - 1].model : '',
    rows,
    note: rows.length
      ? '每行是一次重启前记下的 token 用量，单价按当前设置（峰谷 + 模型）折算；是估算不是账单'
      : '还没有带 token 用量的接续记录：从 0.10.3 起，每次重启都会把本轮 token 写进接续文件',
  };
}
