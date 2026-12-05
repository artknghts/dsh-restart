// 重启前的"待执行"记录：写盘、读回、清理，以及把它同步进工作区的 AGENTS.md
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { readConfig, resolvePendingPath } from './config.mjs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';

export function dshHome() {
  return process.env.DSH_HOME && process.env.DSH_HOME.trim() !== ''
    ? process.env.DSH_HOME
    : join(homedir(), '.dsh');
}

export function pendingPath() {
  return resolvePendingPath(readConfig());
}

const MARK_BEGIN = '<!-- dsh-restart:pending:begin -->';
const MARK_END = '<!-- dsh-restart:pending:end -->';
function freshMs() {
  const h = Number(readConfig().pendingTtlHours);
  return (Number.isFinite(h) && h > 0 ? h : 6) * 60 * 60 * 1000;
}

export function readPending() {
  const p = pendingPath();
  if (!existsSync(p)) return null;
  try {
    const rec = JSON.parse(readFileSync(p, 'utf8'));
    if (!rec || typeof rec.pending !== 'string' || rec.pending.trim() === '') return null;
    const age = Date.now() - Date.parse(rec.createdAt ?? 0);
    rec.ageMs = Number.isFinite(age) ? age : Number.MAX_SAFE_INTEGER;
    rec.fresh = rec.ageMs >= 0 && rec.ageMs < freshMs();
    rec.path = p;
    return rec;
  } catch {
    return null;
  }
}

export function writePending({ pending, reason = '', cwd = '', sessionId = '' }) {
  const p = pendingPath();
  mkdirSync(dirname(p), { recursive: true });
  const rec = {
    version: 1,
    createdAt: new Date().toISOString(),
    reason: String(reason ?? ''),
    pending: String(pending ?? ''),
    cwd: String(cwd ?? ''),
    sessionId: String(sessionId ?? ''),
  };
  writeFileSync(p, JSON.stringify(rec, null, 2), 'utf8');
  return { ...rec, path: p };
}

export function clearPending() {
  const p = pendingPath();
  const existed = existsSync(p);
  if (existed) { try { rmSync(p, { force: true }); } catch {} }
  return existed;
}

function blockText(rec) {
  const when = rec.createdAt ?? '';
  const why = rec.reason ? `（原因：${rec.reason}）` : '';
  return [
    MARK_BEGIN,
    `> **上一次会话在 ${when} 重启前留下了一段待执行${why}。**`,
    '> 请先读完它，再决定继续做什么；读完后调用 `pending_read`（`clear: true`）把它清掉。',
    '',
    rec.pending.trim(),
    MARK_END,
    '',
  ].join('\n');
}

function stripBlock(text) {
  const i = text.indexOf(MARK_BEGIN);
  if (i < 0) return text;
  const j = text.indexOf(MARK_END, i);
  if (j < 0) return text;
  return text.slice(0, i) + text.slice(j + MARK_END.length);
}

export function ensureAgentsBlock(cwd, rec) {
  if (!cwd) return { ok: false, reason: 'no-cwd' };
  mkdirSync(cwd, { recursive: true });
  const file = join(cwd, 'AGENTS.md');
  let text = '';
  try { text = existsSync(file) ? readFileSync(file, 'utf8') : ''; } catch { text = ''; }
  const cleaned = stripBlock(text).replace(/^\s+/, '');
  const next = blockText(rec) + (cleaned.trim() === '' ? '' : cleaned.trimEnd() + '\n');
  writeFileSync(file, next, 'utf8');
  return { ok: true, file, bytes: Buffer.byteLength(next, 'utf8') };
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

export function describe(rec) {
  if (!rec) return '当前没有待执行记录。';
  const ageMs = Number.isFinite(rec.ageMs) ? rec.ageMs
    : (Number.isFinite(Date.parse(rec.createdAt ?? '')) ? Date.now() - Date.parse(rec.createdAt) : 0);
  const fresh = typeof rec.fresh === 'boolean' ? rec.fresh : (ageMs >= 0 && ageMs < 6 * 60 * 60 * 1000);
  const ago = Math.round(ageMs / 1000);
  return [
    `待执行（${rec.createdAt}，约 ${ago} 秒前${fresh ? '' : '，已过期'}）`,
    rec.reason ? `原因：${rec.reason}` : '',
    rec.cwd ? `工作区：${rec.cwd}` : '',
    '',
    rec.pending.trim(),
  ].filter(Boolean).join('\n');
}