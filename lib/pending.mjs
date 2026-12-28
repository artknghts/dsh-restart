// 重启前的「待执行」记录：写盘、读回、清理，以及把它同步进工作区的 AGENTS.md
//
// 0.9.0 起分两档（用户 2026-12-05 21:18 口径）：
//   热备  hot/  —— 默认 30 分钟。只要没超时，无论回填档是 off 还是 full，都会读它。
//   冷备  cold/ —— 热备超时后自动搬进来，默认留 7 天，每天首次运行清一次超时的。
//                  冷备**不会被自动读**，只有用户在对话里明确说「读取接续文件」才读。
// 文件按会话分（sessionId，取不到就退回工作区路径做键），不再是单文件 restart-pending.json。
import {
  readFileSync, writeFileSync, existsSync, mkdirSync, rmSync,
  readdirSync, statSync, renameSync, unlinkSync,
} from 'node:fs';
import { readConfig, resolvePendingPath } from './config.mjs';
import { join, dirname, basename } from 'node:path';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';

export function dshHome() {
  return process.env.DSH_HOME && process.env.DSH_HOME.trim() !== ''
    ? process.env.DSH_HOME
    : join(homedir(), '.dsh');
}

// 老配置里 pendingPath 可以直指一个 .json 文件；那种情况取它所在目录当根。
export function pendingRoot() {
  const p = resolvePendingPath(readConfig());
  return String(p).toLowerCase().endsWith('.json') ? dirname(p) : p;
}
export function hotDir() { return join(pendingRoot(), 'hot'); }
export function coldDir() { return join(pendingRoot(), 'cold'); }
function legacyFile() { return join(pendingRoot(), 'restart-pending.json'); }
function purgeMark() { return join(pendingRoot(), '.cold-purge'); }

function hotMs() {
  // 单位是分钟（0.9.6 起；配置层会把旧的 pendingTtlHours 迁过来）
  const m = Number(readConfig().pendingTtlMinutes);
  return (Number.isFinite(m) && m > 0 ? m : 30) * 60 * 1000;
}
function coldMs() {
  const d = Number(readConfig().coldKeepDays);
  return (Number.isFinite(d) && d > 0 ? d : 7) * 24 * 60 * 60 * 1000;
}

function safeKey(s) {
  const t = String(s || '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');
  return (t || 'default').slice(0, 80);
}

// 会话键：有 sessionId 用 sessionId；没有就用工作区路径的短哈希（同一工作区多次重启会落到同一个键，旧的同名文件被覆盖，这是想要的行为）
function recordKey(rec) {
  if (rec && rec.sessionId) return safeKey(rec.sessionId);
  const h = createHash('sha1').update(String((rec && rec.cwd) || '')).digest('hex').slice(0, 12);
  return 'cwd_' + h;
}

function readJsonFile(p) {
  try {
    const rec = JSON.parse(readFileSync(p, 'utf8'));
    if (!rec || typeof rec.pending !== 'string' || rec.pending.trim() === '') return null;
    rec.path = p;
    const t = Date.parse(rec.createdAt ?? '');
    rec.ageMs = Number.isFinite(t) ? Date.now() - t : Number.MAX_SAFE_INTEGER;
    return rec;
  } catch { return null; }
}

function listIn(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir)) {
    if (!name.toLowerCase().endsWith('.json')) continue;
    const rec = readJsonFile(join(dir, name));
    if (rec) out.push(rec);
  }
  return out.sort((a, b) => Date.parse(b.createdAt ?? 0) - Date.parse(a.createdAt ?? 0));
}

export function listHot() {
  migrateLegacy();
  return listIn(hotDir()).map((r) => ({ ...r, heat: 'hot', fresh: r.ageMs >= 0 && r.ageMs < hotMs() }));
}
export function listCold() {
  return listIn(coldDir()).map((r) => ({ ...r, heat: 'cold' }));
}

// 0.10.7：接续路径换成别处时，hot/、cold/ 也得跟着建出来，不然第一条记录写不进去。
export function ensureDirs() {
  const made = [];
  for (const d of [hotDir(), coldDir()]) {
    try { mkdirSync(d, { recursive: true }); made.push(d); } catch {}
  }
  return made;
}

// 旧单文件（restart-pending.json）迁进 hot/，只做一次。
// 0.9.0 首次启动时 hot/ 还是空的，必须先迁再注入，否则老记录会漏读。
export function migrateLegacy() {
  const legacy = legacyFile();
  if (!existsSync(legacy)) return null;
  const rec = readJsonFile(legacy);
  if (!rec) { try { rmSync(legacy, { force: true }); } catch {} return null; }
  try {
    mkdirSync(hotDir(), { recursive: true });
    const target = join(hotDir(), recordKey(rec) + '.json');
    writeFileSync(target, JSON.stringify(stripRuntime(rec), null, 2), 'utf8');
    rmSync(legacy, { force: true });
    return { ...rec, path: target };
  } catch { return rec; }
}

function stripRuntime(rec) {
  const { ageMs, fresh, heat, path, ...rest } = rec;
  return rest;
}

// 热备超时 → 搬进冷备。每条读路径上顺手调用，代价很小。
export function promoteExpired() {
  const moved = [];
  for (const rec of listHot()) {
    if (rec.ageMs < hotMs()) continue;
    try {
      mkdirSync(coldDir(), { recursive: true });
      const stem = basename(rec.path, '.json');
      const stamp = String(rec.createdAt || new Date().toISOString()).replace(/[:.]/g, '-');
      const target = join(coldDir(), stem + '__' + stamp + '.json');
      const body = { ...stripRuntime(rec), cold: true, movedAt: new Date().toISOString() };
      writeFileSync(target, JSON.stringify(body, null, 2), 'utf8');
      unlinkSync(rec.path);
      moved.push({ ...body, path: target });
    } catch {}
  }
  return moved;
}

// 冷备清理：每天首次运行做一次（用标记文件记日期）
export function purgeCold(today = new Date().toISOString().slice(0, 10)) {
  let last = '';
  try { last = readFileSync(purgeMark(), 'utf8').trim(); } catch {}
  if (last === today) return { skipped: true, removed: 0 };
  let removed = 0;
  const keep = coldMs();
  for (const rec of listCold()) {
    const t = Date.parse(rec.createdAt ?? '');
    const age = Number.isFinite(t) ? Date.now() - t : Number.MAX_SAFE_INTEGER;
    if (age >= keep) {
      try { rmSync(rec.path, { force: true }); removed += 1; } catch {}
    }
  }
  try {
    mkdirSync(pendingRoot(), { recursive: true });
    writeFileSync(purgeMark(), today + '\n', 'utf8');
  } catch {}
  return { skipped: false, removed };
}

// 写一条热备记录（同一会话/工作区覆盖旧的）
export function writePending({ pending, reason = '', cwd = '', sessionId = '', autoExecute = true }) {
  mkdirSync(hotDir(), { recursive: true });
  const rec = {
    version: 2,
    createdAt: new Date().toISOString(),
    reason: String(reason ?? ''),
    pending: String(pending ?? ''),
    cwd: String(cwd ?? ''),
    sessionId: String(sessionId ?? ''),
    heat: 'hot',
    // 1.2.3（9.2）：工作票第 4 项——本次重启后要不要自动执行接续。
    // false = 只回填到输入框、不自动发送（即使用户全局开着自动发送）；老记录没有这个字段按 true（跟随设置页）。
    autoExecute: autoExecute !== false,
  };
  const p = join(hotDir(), recordKey(rec) + '.json');
  writeFileSync(p, JSON.stringify(rec, null, 2), 'utf8');
  return { ...rec, path: p, id: basename(p, '.json') };
}

// 读：默认只读热备；cold=true 才读冷备。
// 选择顺序：sessionId 命中 → 工作区命中 → 最新一条。
export function readPending(opts = {}) {
  migrateLegacy();
  if (opts.cold === true) {
    const first = listCold()[0] || null;
    return first ? { ...first, id: basename(first.path, '.json') } : null;
  }
  promoteExpired();
  const hot = listHot();
  if (hot.length === 0) return null;
  let pick = null;
  if (opts.sessionId) pick = hot.find((r) => r.sessionId && r.sessionId === String(opts.sessionId)) || null;
  if (!pick && opts.cwd) pick = hot.find((r) => r.cwd && String(r.cwd).toLowerCase() === String(opts.cwd).toLowerCase()) || null;
  if (!pick) pick = hot[0];
  return { ...pick, id: basename(pick.path, '.json') };
}

// 清：默认清掉工作区/会话命中的热备；all=true 清空全部热备
export function clearPending(opts = {}) {
  const removed = [];
  const hot = listHot();
  for (const rec of hot) {
    const hit = opts.all === true
      || (opts.id && basename(rec.path, '.json') === String(opts.id))
      || (opts.sessionId && rec.sessionId === String(opts.sessionId))
      || (opts.cwd && rec.cwd && String(rec.cwd).toLowerCase() === String(opts.cwd).toLowerCase());
    if (!hit) continue;
    try { rmSync(rec.path, { force: true }); removed.push(rec); } catch {}
  }
  return removed;
}

// 清冷备（只动 cold/，不碰热备）
export function clearCold() {
  const removed = [];
  for (const rec of listCold()) {
    try { rmSync(rec.path, { force: true }); removed.push(rec); } catch {}
  }
  return removed;
}

const MARK_BEGIN = '<!-- dsh-restart:pending:begin -->';
const MARK_END = '<!-- dsh-restart:pending:end -->';

function oneBlock(rec) {
  const when = rec.createdAt ?? '';
  const why = rec.reason ? `（原因：${rec.reason}）` : '';
  const heat = rec.heat === 'cold' ? '［冷备］' : '';
  return [
    `> **上一次会话在 ${when} 重启前留下了一段待执行${why}。**`,
    rec.heat === 'cold'
      ? '> 这条已转入冷备：不主动执行，用户明确说「读取接续文件」时才读。'
      : '> 请先读完它，再决定继续做什么；读完后调用 `pending_read`（`clear: true`）把它清掉。',
    '',
    heat + rec.pending.trim(),
  ].join('\n');
}

function blockText(recs) {
  const arr = Array.isArray(recs) ? recs : [recs];
  return [MARK_BEGIN, arr.map(oneBlock).join('\n\n'), MARK_END, ''].join('\n');
}

function stripBlock(text) {
  const i = text.indexOf(MARK_BEGIN);
  if (i < 0) return text;
  const j = text.indexOf(MARK_END, i);
  if (j < 0) return text;
  return text.slice(0, i) + text.slice(j + MARK_END.length);
}

// recs 可以是单条记录，也可以是同一工作区的多条（多会话时不会互相覆盖）
export function ensureAgentsBlock(cwd, recs) {
  if (!cwd) return { ok: false, reason: 'no-cwd' };
  const arr = (Array.isArray(recs) ? recs : [recs]).filter(Boolean);
  if (arr.length === 0) return { ok: false, reason: 'empty' };
  mkdirSync(cwd, { recursive: true });
  const file = join(cwd, 'AGENTS.md');
  let text = '';
  try { text = existsSync(file) ? readFileSync(file, 'utf8') : ''; } catch { text = ''; }
  const cleaned = stripBlock(text).replace(/^\s+/, '');
  const next = blockText(arr) + (cleaned.trim() === '' ? '' : cleaned.trimEnd() + '\n');
  writeFileSync(file, next, 'utf8');
  return { ok: true, file, bytes: Buffer.byteLength(next, 'utf8'), count: arr.length };
}

export function removeAgentsBlock(cwd) {
  if (!cwd) return { ok: false, reason: 'no-cwd' };
  const file = join(cwd, 'AGENTS.md');
  if (!existsSync(file)) return { ok: true, removed: false };
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch { return { ok: false, reason: 'read-failed' }; }
  const next = stripBlock(text);
  if (next === text) return { ok: true, removed: false };
  if (next.trim() === '') { try { rmSync(file, { force: true }); } catch {} return { ok: true, removed: true, deleted: true }; }
  writeFileSync(file, next.replace(/^\s+/, ''), 'utf8');
  return { ok: true, removed: true };
}

function agoText(ageMs) {
  if (!Number.isFinite(ageMs)) return '时间不明';
  const s = Math.max(0, Math.round(ageMs / 1000));
  if (s < 90) return s + ' 秒前';
  if (s < 5400) return Math.round(s / 60) + ' 分钟前';
  if (s < 172800) return Math.round(s / 3600) + ' 小时前';
  return Math.round(s / 86400) + ' 天前';
}

export function describe(rec, opts = {}) {
  if (!rec) {
    return opts.cold
      ? '当前没有冷备记录。（热备超时后才会转进冷备；冷备要用面板里设的冷备唤醒词才读）'
      : '当前没有待执行记录。';
  }
  const ago = agoText(rec.ageMs);
  const fresh = typeof rec.fresh === 'boolean' ? rec.fresh : (rec.ageMs >= 0 && rec.ageMs < hotMs());
  const cold = rec.heat === 'cold' || rec.cold === true;
  let phrase = '读取接续文件';
  try { const p = String(readConfig().coldWakePhrases || '').split(/[,，;；]/)[0].trim(); if (p) phrase = p; } catch {}
  const c = rec.cost || null;
  const costLine = (c && Number(c.eachYuan) > 0)
    ? (Number(c.limitYuan) > 0
      ? `本轮开销：近 ${c.rounds} 轮平均约 ${Number(c.eachYuan).toFixed(3)} 元/次；本会话已用 ${Number(c.spentYuan).toFixed(3)} / 限额 ${Number(c.limitYuan)} 元，还够 ${c.times >= 0 ? c.times : 0} 次`
      : `本轮开销：近 ${c.rounds} 轮平均约 ${Number(c.eachYuan).toFixed(3)} 元/次；限额不限`)
    : '';
  return [
    `${cold ? '冷备记录' : '待执行'}（${rec.createdAt}，约 ${ago}${cold ? '，冷备：默认不自动读，在输入框里打「' + phrase + '」才会读' : (fresh ? '，热备未超时' : '，热备已超时')}）`,
    rec.reason ? `原因：${rec.reason}` : '',
    rec.cwd ? `工作区：${rec.cwd}` : '',
    costLine,
    rec.autoExecute === false ? '自动执行：工作票签了「不自动执行」——重启后只回填，不自动发送' : '',
    '',
    rec.pending.trim(),
  ].filter(Boolean).join('\n');
}

// 冷备可能有多条：给一份清单（每条都带日期和原因，正文截断）
export function describeColdList(list) {
  if (!list || list.length === 0) return '当前没有冷备记录。';
  const lines = ['冷备里有 ' + list.length + ' 条（不主动执行；要看某条正文就把 id 给我）：'];
  for (const r of list) {
    const text = String(r.pending || '').replace(/\s+/g, ' ').trim();
    lines.push(`- ${basename(r.path, '.json')} ｜ ${r.createdAt} ｜ ${agoText(r.ageMs)}${r.reason ? ' ｜ ' + r.reason : ''} ｜ ${text.slice(0, 40)}${text.length > 40 ? '…' : ''}`);
  }
  return lines.join('\n');
}
