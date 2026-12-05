// 官方价表抓取（0.10.0）：DSH 里的模型名如果不在内置表里，就去 DeepSeek 文档的 .md 版本拉一次价格。
// 来源：https://api-docs.deepseek.com/zh-cn/quick_start/pricing.md （页面右上角「复制 Markdown」同款）
// 只解析「模型细节」那张表里价格(2) 的 6 行；解析不出来就返回失败，交给内置表/兜底，不猜。
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { restartRoot } from './config.mjs';

const DOC_URL = 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing.md';
const CACHE = () => join(restartRoot(), 'pricing-cache.json');
const TTL_MS = 6 * 3600 * 1000; // 6 小时

function cells(line) {
  return line.split('|').slice(1, -1).map((s) => s.trim());
}

function num(s) {
  const m = String(s).replace(/,/g, '').match(/(\d+(?:\.\d+)?)/);
  return m ? Number(m[1]) : NaN;
}

// 解析 md 表格 → { 'deepseek-flash': {peak:{input,cacheRead,output}, off:{...}}, ... }
export function parsePriceDoc(md) {
  const lines = String(md || '').split('\n');
  let models = null;
  const book = {};
  for (const line of lines) {
    if (!line.trim().startsWith('|')) continue;
    const c = cells(line);
    if (!models && c.length >= 4 && /模型/.test(c[0]) && c.slice(3).some((x) => /^deepseek-/.test(x))) {
      models = c.slice(3).map((x) => x.replace(/\(\d+\)/g, '').trim().toLowerCase());
      for (const m of models) book[m] = { peak: {}, off: {} };
      continue;
    }
    if (!models || c.length < 4) continue;
    if (!/价格/.test(c[0])) continue;
    const row = c[1];
    const slot = /缓存命中|缓存未命中|输出/.exec(row);
    if (!slot) continue;
    const key = row.indexOf('缓存命中') >= 0 && row.indexOf('未命中') < 0 ? 'cacheRead'
      : row.indexOf('未命中') >= 0 ? 'input' : 'output';
    const when = /高峰/.test(c[2]) ? 'peak' : (/空闲/.test(c[2]) ? 'off' : '');
    if (!when) continue;
    for (let i = 0; i < models.length; i++) {
      const v = num(c[3 + i]);
      if (Number.isFinite(v)) book[models[i]][when][key] = v;
    }
  }
  for (const m of Object.keys(book)) {
    for (const w of ['peak', 'off']) {
      if (!Number.isFinite(book[m][w].input) || !Number.isFinite(book[m][w].cacheRead) || !Number.isFinite(book[m][w].output)) {
        delete book[m];
        break;
      }
    }
  }
  return book;
}

function readCache() {
  try {
    const j = JSON.parse(readFileSync(CACHE(), 'utf8'));
    if (j && j.book && Date.now() - Number(j.fetchedAt) < TTL_MS) return j;
  } catch {}
  return null;
}

// 返回 { ok, book, fetchedAt, cached, why }
export async function loadPriceBook(opts = {}) {
  const force = opts.force === true;
  if (!force) {
    const c = readCache();
    if (c) return { ok: true, book: c.book, fetchedAt: c.fetchedAt, cached: true };
  }
  let md = '';
  try {
    const r = await fetch(DOC_URL, { headers: { 'user-agent': 'dsh-restart/price-sync' }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) return { ok: false, why: 'HTTP ' + r.status };
    md = await r.text();
  } catch (e) {
    return { ok: false, why: '连不上文档站：' + (e && e.message ? e.message : e) };
  }
  const book = parsePriceDoc(md);
  if (!Object.keys(book).length) return { ok: false, why: '文档表格没解析出价格（页面结构可能变了）' };
  const rec = { book, fetchedAt: Date.now(), url: DOC_URL };
  try {
    mkdirSync(restartRoot(), { recursive: true });
    writeFileSync(CACHE(), JSON.stringify(rec, null, 2) + '\n', 'utf8');
  } catch {}
  return { ok: true, book, fetchedAt: rec.fetchedAt, cached: false };
}

export function cacheAgeMs() {
  try { return Date.now() - statSync(CACHE()).mtimeMs; } catch { return Infinity; }
}
