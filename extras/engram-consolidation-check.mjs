#!/usr/bin/env node
// dsh-restart 可选体检脚本（extras/，只随 GitHub 仓库提供，不在 npm 安装包里、也不随插件同步到 restart-dsh\scripts\）
//
// 它只回答一件事：如果现在重启 DSH，约 startupDelayMs（本机配置为 10 分钟）后，
// @kenz1117/dsh-engram 的「整理」定时器到了点，会不会真的跑整理？
//
// 依据 dsh-engram 源码（2026-12 查的是 0.13.25）：
//   - apply() 里挂两个定时器：启动后 setTimeout(runConsolidateOnce, startupDelayMs) 一次 + setInterval(runConsolidateOnce, 24h)。
//   - runConsolidateOnce() 先打开 user 库（<dbDir>/user.db），再问 changedSinceLastConsolidation(store)：
//       分界 = op_log 里最新一条 op='consolidation' 的 seq；若没有这样的行 → 视为有变更（会跑）；
//       否则统计 seq 之后的 op，属于写操作白名单（write / write-merge / update / superseded / forget / restore / decay / import / governance）的条数 > 0 才跑整理，
//       没有就只打印一行 skipped 直接返回。
//   - 默认 enabled=true、startupDelayMs=60000；本机 cordis.patch.yml 把 startupDelayMs 设成了 600000。
//
// 只对「dsh-engram 的 user.db 整理定时器」这一部分有效：不管其它插件、其它库（shared/项目库不由这个定时器整理）、也不管整理真正跑起来要多久（只给出过去几次的耗时作参考）。
// 只读：不改任何文件/配置，也不会触发整理。
//
// 用法：
//   node extras/engram-consolidation-check.mjs
//   node extras/engram-consolidation-check.mjs --json
//   node extras/engram-consolidation-check.mjs --home D:\.dsh --profile desktop
// 需要 Node >= 22.5（内置 node:sqlite）；DSH 自带的 Node 24 可直接跑。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WATCHED_OPS = ['write', 'write-merge', 'update', 'superseded', 'forget', 'restore', 'decay', 'import', 'governance'];

function parseArgs(argv) {
  const out = { json: false, home: process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), profile: 'desktop' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') out.json = true;
    else if (a === '--home' && argv[i + 1]) out.home = argv[++i];
    else if (a === '--profile' && argv[i + 1]) out.profile = argv[++i];
    else if (a === '--help' || a === '-h') out.help = true;
  }
  return out;
}

function stripQuotes(s) {
  let v = String(s || '').trim();
  if ((v.startsWith("'") && v.endsWith("'")) || (v.startsWith('"') && v.endsWith('"'))) v = v.slice(1, -1);
  return v;
}

// 从 profile 的 cordis.patch.yml 里取 dsh-engram 这一块的 config（只做朴素扫描，够用）
function readEngramPatch(patchFile) {
  let text = '';
  try { text = fs.readFileSync(patchFile, 'utf8'); } catch { return { ok: false, why: '读不到 cordis.patch.yml' }; }
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^\s*-\s*id:\s*['"]?dsh-engram['"]?\s*$/.test(l));
  if (start < 0) return { ok: false, why: 'cordis.patch.yml 里没有 id: dsh-engram' };
  const out = { ok: true, dbDir: '', startupDelayMs: null, enabled: null, raw: {} };
  let inConsolidation = false;
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*-\s*id:/.test(l) || /^\S/.test(l)) break;
    const m = l.match(/^(\s*)([A-Za-z0-9_]+):\s*(.*)$/);
    if (!m) continue;
    const indent = m[1].length, key = m[2], rest = m[3].trim();
    if (key === 'consolidation' && /^\s*$/.test(rest)) { inConsolidation = true; out.raw.consolidationIndent = indent; continue; }
    if (inConsolidation && indent <= out.raw.consolidationIndent) inConsolidation = false;
    if (inConsolidation) {
      if (key === 'startupDelayMs') out.startupDelayMs = Number(rest);
      if (key === 'enabled') out.enabled = rest === 'true';
      continue;
    }
    if (key === 'dbDir') out.dbDir = stripQuotes(rest);
    if (key === 'name') out.name = stripQuotes(rest);
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('用法: node extras/engram-consolidation-check.mjs [--json] [--home <DSH_HOME>] [--profile <name>]');
    process.exit(0);
  }
  const dshHome = path.resolve(args.home);
  const profileDir = path.join(dshHome, 'profiles', args.profile);
  const patchFile = path.join(profileDir, 'cordis.patch.yml');
  const pkgFile = path.join(profileDir, 'node_modules', '@kenz1117', 'dsh-engram', 'package.json');
  const res = {
    scope: '只查 dsh-engram 的 user.db 整理定时器（其它插件 / 其它库不在范围内）',
    dshHome, profileDir, patchFile,
    engramVersion: null, installed: false,
    dbDir: '', dbFile: '', dbExists: false,
    consolidationEnabled: null, startupDelayMs: null,
    lastConsolidation: null, watchedSince: {}, watchedTotal: 0,
    pastTookMs: { last: null, max: null, samples: 0 },
    willRunAfterRestart: null, verdict: '', error: null,
  };
  try {
    if (fs.existsSync(pkgFile)) {
      const pj = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
      res.installed = true;
      res.engramVersion = pj.version || null;
    }
    const patch = readEngramPatch(patchFile);
    if (!patch.ok) res.error = patch.why;
    res.consolidationEnabled = patch.ok ? (patch.enabled === null ? true : patch.enabled) : true;
    res.startupDelayMs = patch.ok ? (patch.startupDelayMs === null ? 60000 : patch.startupDelayMs) : 60000;
    res.dbDir = patch.ok && patch.dbDir ? path.resolve(dshHome, patch.dbDir.replace(/^['"]|['"]$/g, '')) : path.join(dshHome, 'engram');
    res.dbFile = path.join(res.dbDir, 'user.db');

    if (res.consolidationEnabled === false) {
      res.willRunAfterRestart = false;
      res.verdict = 'engram 配置里 consolidation.enabled 为 false：不会挂整理定时器，重启后不会跑整理。';
      return finish(res, args);
    }
    if (!res.installed) {
      res.willRunAfterRestart = false;
      res.verdict = '这个 profile 里没装 @kenz1117/dsh-engram：不适用。';
      return finish(res, args);
    }
    if (!fs.existsSync(res.dbFile)) {
      res.error = 'user.db 不存在（' + res.dbFile + '）';
      res.verdict = '找不到 engram 的 user.db，判断不了；若确实没有 user 库，整理定时器打开空库时也会建库，按代码「没有 consolidation 记录 → 视为有变更」会跑一次。';
      return finish(res, args);
    }
    res.dbExists = true;
    let DatabaseSync;
    try { ({ DatabaseSync } = await import('node:sqlite')); }
    catch { res.error = '当前 Node 没有 node:sqlite（需要 Node >= 22.5；DSH 自带的 Node 24 可直接跑）'; res.verdict = '无法读取数据库。'; return finish(res, args); }
    const db = new DatabaseSync(res.dbFile, { readOnly: true });
    try {
      const last = db.prepare("SELECT seq, at, detail FROM op_log WHERE op = 'consolidation' ORDER BY seq DESC LIMIT 1").get();
      if (!last) {
        res.willRunAfterRestart = true;
        res.verdict = 'op_log 里还没有 consolidation 记录 → 按 engram 代码视为有变更：重启后约 ' + Math.round(res.startupDelayMs / 60000) + ' 分钟会真跑一次整理。';
      } else {
        res.lastConsolidation = { seq: last.seq, at: last.at, detail: last.detail };
        let detail = null; try { detail = JSON.parse(last.detail || '{}'); } catch {}
        const seg = Math.max(0, Number(last.seq));
        const rows = db.prepare('SELECT op, COUNT(*) AS c FROM op_log WHERE seq > ? GROUP BY op').all(seg);
        for (const r of rows) res.watchedSince[r.op] = Number(r.c);
        res.watchedTotal = WATCHED_OPS.reduce((n, op) => n + (res.watchedSince[op] || 0), 0);
        res.willRunAfterRestart = res.watchedTotal > 0;
        const past = db.prepare("SELECT detail FROM op_log WHERE op = 'consolidation' ORDER BY seq DESC LIMIT 15").all();
        const tooks = [];
        for (const p of past) { try { const d = JSON.parse(p.detail || '{}'); if (Number.isFinite(d.tookMs)) tooks.push(Number(d.tookMs)); } catch {} }
        if (tooks.length) { res.pastTookMs = { last: tooks[0], max: Math.max(...tooks), samples: tooks.length }; }
        const when = last.at ? new Date(Number(last.at)).toLocaleString('zh-CN', { hour12: false }) : '?';
        const mins = Math.round(res.startupDelayMs / 60000);
        if (res.willRunAfterRestart) {
          const ops = WATCHED_OPS.filter((op) => (res.watchedSince[op] || 0) > 0).map((op) => op + '×' + res.watchedSince[op]).join('、');
          res.verdict = '会跑：上次整理（seq=' + last.seq + '，' + when + '，' + (detail && detail.tookMs !== undefined ? detail.tookMs + ' ms' : '耗时未知') + '）之后还有 ' + res.watchedTotal + ' 条内容变更（' + ops + '）→ 重启后约 ' + mins + ' 分钟 engram 会真跑一次整理。过去 ' + res.pastTookMs.samples + ' 次里耗时最大 ' + (res.pastTookMs.max === null ? '未知' : res.pastTookMs.max + ' ms') + '（仅供参考）。';
        } else {
          res.verdict = '不会跑整理：上次整理（seq=' + last.seq + '，' + when + '）之后没有任何内容变更类操作（write/update/forget… 0 条）→ 重启后约 ' + mins + ' 分钟定时器会到点，但代码会直接跳过（只打一行 skipped）。注意：此后一旦有新写入，再重启又会变成「会跑」。';
        }
      }
    } finally { try { db.close(); } catch {} }
    return finish(res, args);
  } catch (e) {
    res.error = String(e && e.message ? e.message : e);
    res.verdict = '检查出错：' + res.error;
    return finish(res, args, 1);
  }
}

function finish(res, args, code = 0) {
  if (args.json) { console.log(JSON.stringify(res, null, 2)); process.exit(code); }
  console.log('dsh-restart 可选体检：engram 整理定时器（只对 @kenz1117/dsh-engram 的 user.db 这一部分有效）');
  console.log('  作用域：' + res.scope);
  console.log('  engram 版本：' + (res.installed ? res.engramVersion : '未安装') + '（' + res.profileDir + '）');
  console.log('  配置文件：' + res.patchFile);
  console.log('  engram 库目录：' + res.dbDir + (res.dbExists ? '（user.db 存在）' : '（user.db 不存在）'));
  console.log('  整理定时器：' + (res.consolidationEnabled === false ? '关（enabled=false）' : '开；重启后第一次约 ' + Math.round(res.startupDelayMs / 60000) + ' 分钟（' + res.startupDelayMs + ' ms），另有每 24 小时一次'));
  if (res.lastConsolidation) {
    const when = res.lastConsolidation.at ? new Date(Number(res.lastConsolidation.at)).toLocaleString('zh-CN', { hour12: false }) : '?';
    console.log('  上次整理：seq=' + res.lastConsolidation.seq + '，' + when);
    console.log('  上次整理之后的操作：' + (Object.keys(res.watchedSince).length ? Object.entries(res.watchedSince).map(([k, v]) => k + '×' + v).join('、') : '无') + '；其中计入「有变更」的 ' + res.watchedTotal + ' 条');
    if (res.pastTookMs.samples) console.log('  过去 ' + res.pastTookMs.samples + ' 次整理耗时：最近 ' + res.pastTookMs.last + ' ms，最大 ' + res.pastTookMs.max + ' ms');
  }
  console.log('  结论：' + res.verdict);
  if (res.error && !/读不到|不适用|不存在/.test(res.verdict)) console.log('  错误：' + res.error);
  process.exit(code);
}

await main();
