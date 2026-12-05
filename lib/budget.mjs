// 会话级开销（0.10.0）：「总开销上限」按会话算，窗口从用户最后一次亲手输入开始。
// 判据全在会话日志里：
//   - user/message 且内容不是插件回填的那段 → 窗口起点（用户自己又说话了，重新计数）
//   - assistant/message 的 usage → 该轮消耗，按当前模型峰谷价折算
// 插件回填的内容来自 pending 记录（或「固定回填文本」），命中就跳过，不算用户输入。
import { findSessionLog, newestSessionLog, readRounds, detectModel, roundCost, eachRecord } from './usage.mjs';
import { listHot, listCold } from './pending.mjs';

const HEAD = 40;

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join('');
}

function norm(s) {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

export function backfillHeads(cfg) {
  const heads = [];
  const add = (s) => {
    const t = norm(s).slice(0, HEAD);
    if (t.length >= 2) heads.push(t);
  };
  try { for (const r of listHot()) add(r.pending); } catch {}
  try { for (const r of listCold()) add(r.pending); } catch {}
  add(cfg && cfg.restoreDefaultText ? cfg.restoreDefaultText : '已重启');
  return heads;
}

function isBackfill(text, heads) {
  const t = norm(text);
  if (!t) return true;
  for (const h of heads) {
    if (t.indexOf(h) >= 0 || h.indexOf(t.slice(0, HEAD)) >= 0) return true;
  }
  return false;
}

// 扫日志拿「最后一次用户亲手输入」的时间（毫秒）
export function userInputScan(file, heads) {
  if (!file) return 0;
  let last = 0;
  for (const j of eachRecord(file)) {
    if (j.type !== 'user/message') continue;
    const text = textOf(j.data && j.data.content);
    if (isBackfill(text, heads)) continue;
    const t = Number(j.time) || 0;
    if (t > last) last = t;
  }
  return last;
}

export function budgetReport(cfg, sessionId = '', opts = {}) {
  const file = (opts.file) || (sessionId ? (findSessionLog(sessionId) || newestSessionLog()) : newestSessionLog());
  if (!file) return { ok: false, why: '没找到会话日志' };
  const model = detectModel(file);
  const rounds = readRounds(file, 200);
  const heads = backfillHeads(cfg);
  const win = opts.windowStart != null ? Number(opts.windowStart) : userInputScan(file, heads);
  const after = rounds.filter((r) => Number(r.time) > win);
  // 每轮按它自己那一轮实际用的模型取价（DeepSeek 走官方表、其它模型用手填价），再累加。
  let spent = 0;
  const models = [];
  for (const r of after) {
    const m = r.model || model;
    if (m && models.indexOf(m) < 0) models.push(m);
    spent += roundCost(cfg, m, r, opts.book).yuan;
  }
  const limit = Number(cfg && cfg.budgetYuan) || 0;
  const spentYuan = Math.round(spent * 10000) / 10000;
  return {
    ok: true,
    file,
    model,
    models,
    sessionId: sessionId || '',
    windowStart: win,
    windowStartIso: win ? new Date(win).toISOString() : null,
    rounds: after.length,
    spentYuan,
    limitYuan: limit,
    remainYuan: limit > 0 ? Math.max(0, Math.round((limit - spentYuan) * 10000) / 10000) : 0,
    exceeded: limit > 0 && spent >= limit,
  };
}
