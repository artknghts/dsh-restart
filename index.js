import { defineToolCompat } from './define-tool.js';
import { spawn, spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { readConfig, saveConfig, DEFAULTS, resolvePendingPath, restartRoot } from './lib/config.mjs';
import { appendFileSync, readFileSync, writeFileSync, existsSync, mkdirSync, openSync, readSync, closeSync, statSync, readdirSync, copyFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  writePending, readPending, clearPending,
  ensureAgentsBlock, removeAgentsBlock, describe, dshHome,
  listHot, listCold, describeColdList, promoteExpired, purgeCold, clearCold, migrateLegacy, ensureDirs, pendingRoot,
} from './lib/pending.mjs';
import { usageReport, pendingCosts, newestSessionLog } from './lib/usage.mjs';
import { budgetReport } from './lib/budget.mjs';
import { loadPriceBook } from './lib/pricing.mjs';
import { finalOutputAfter } from './lib/final-output.mjs';

// ⚠️ 这个文件**不能有** `export default`。
// 宿主加载插件时会先走 cordis-plugin-loader 的 `unwrapExports()`：
//     exports = exports.default ?? exports
// 一旦有 default 导出，插件对象就变成那个裸 apply 函数，`apply.inject` 就丢了 →
// Cordis 按"无依赖"起插件 → 第一次读 `ctx.tools` 抛
//     cannot get property "tools" without inject
// 然后 apply 整个失败，三个工具一个都注册不上（2026-12-05 就是这么栽的）。
// 只保留具名导出 `apply` + `inject`，和 dsh-plugin-updates 等能正常加载的插件保持一致。
export const inject = ['tools'];

const here = dirname(fileURLToPath(import.meta.url));
const RESTART_PS1 = join(here, 'scripts', 'restart.ps1');
const RELAUNCH_PS1 = join(here, 'scripts', 'relaunch.ps1');
const LOG = join(dshHome(), 'restart-dsh.log');

// 从工具执行上下文里取会话 id / 工作区，供「按会话分文件」用
// 2026-12-05 21:31 踩坑：只读 header.meta.cwd 拿到的是 D:\.dsh\profiles\desktop（启动目录），
// 接续记录就被写进了 profile 的 AGENTS.md，工作区里根本看不见 = 用户说的「没有回填和接续」。
// 现在按候选顺序取，并拒绝 profiles 目录；取到哪个字段会写进日志，下次重启一看便知。
function isProfileDir(p) {
  return /[\\/]profiles[\\/][^\\/]+$/i.test(String(p || ''));
}
function execContext(exec) {
  const s = exec && exec.agent && exec.agent.session;
  const header = (s && s.header) || {};
  const meta = header.meta || {};
  const id = header.id || (s && s.id) || '';
  const candidates = [s && s.cwd, header.cwd, meta.cwd, exec && exec.cwd];
  let cwd = '';
  let picked = 'none';
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    const v = typeof c === 'string' ? c : (c && typeof c.path === 'string' ? c.path : '');
    if (v && !isProfileDir(v)) { cwd = v; picked = ['session.cwd', 'header.cwd', 'header.meta.cwd', 'exec.cwd'][i]; break; }
  }
  log('工具上下文：sessionId=' + (typeof id === 'string' ? id : '')
    + ' cwd=' + cwd + '（来源=' + picked + '，候选=' + JSON.stringify(candidates.map((x) => (typeof x === 'string' ? x : null))) + '）');
  return {
    sessionId: typeof id === 'string' ? id : (id && id.toString ? id.toString() : ''),
    cwd: cwd || '',
  };
}

// ── 兜底核对：本回合的最终输出到底有没有真的落盘 ───────────────────────────
// 用户 2026-12-05 21:42 的判定：兜底不能删；正确的顺序是「输出做完 → 工作票成立 → 才动手」。
// 工作票三项里 dataSaved / pendingWritten 能核验，outputDone 以前只能靠自觉。
// 这里把它接到会话日志上：DSH 每轮都把记录追加进 session.v4.jsonl.zstd，
// 找到 time > 武装时刻 的「最终输出」才算输出做完：
//   · turn/end；
//   · 或 assistant/message 的内容里只有 text、没有 tool-call（这就是本回合的收尾消息）。
// 读不到日志（没有 sessionId / 拿不到 zstd）就退回只等 turn-stopping，绝不盲杀。
const FALLBACK_FIRST_MS = 20 * 1000;
const FALLBACK_INTERVAL_MS = 5 * 1000;
const FALLBACK_MAX_MS = 10 * 60 * 1000;

function findSessionLog(sessionId) {
  if (!sessionId) return '';
  const root = join(dshHome(), 'sessions');
  let dirs = [];
  try {
    dirs = readdirSync(root).filter((d) => {
      try { return statSync(join(root, d)).isDirectory(); } catch { return false; }
    });
  } catch { return ''; }
  for (const d of dirs) {
    const dir = join(root, d, sessionId);
    for (const f of ['session.v4.jsonl.zstd', 'session.jsonl.zstd']) {
      const p = join(dir, f);
      try { if (statSync(p).isFile()) return p; } catch {}
    }
  }
  return '';
}

function pluginVersion() {  try { return JSON.parse(readFileSync(join(here, 'package.json'), 'utf8')).version || '?'; }
  catch { return '?'; }
}

let liveBalance = null;
let liveTimer = null;
function refreshLiveBalance(ctx) {
  const get = (n) => { try { return ctx.get ? ctx.get(n) : undefined; } catch { return undefined; } };
  const done = (r) => { liveBalance = r; log(r.ok ? ("自动读余额：" + r.balance + " " + r.currency + "（" + r.via + "）") : ("自动读余额失败：" + r.why)); return r; };
  return (async () => {
    try {
      const credSvc = get("credentials");
      if (credSvc && typeof credSvc.resolve === "function") {
        let cred = null;
        try { cred = await credSvc.resolve("DEEPSEEK_API_KEY"); } catch {}
        if (cred && cred.value) {
          const res = await fetch("https://api.deepseek.com/user/balance", { headers: { authorization: "Bearer " + cred.value }, signal: AbortSignal.timeout(8000) });
          if (res.ok) {
            const j = await res.json();
            const list = Array.isArray(j && j.balance_infos) ? j.balance_infos : [];
            const pick = list.filter((x) => x && String(x.currency).toUpperCase() === "CNY")[0] || list[0];
            if (pick) return done({ ok: true, balance: Number(pick.total_balance) || 0, currency: pick.currency || "CNY", via: "api-key", at: Date.now() });
          }
        }
      }
      const acc = get("deepseekAccount");
      if (acc && typeof acc.getBalance === "function") {
        const b = await acc.getBalance({ version: "0.2.0-rc.2", locale: "zh-CN", timezoneOffsetSeconds: -(new Date().getTimezoneOffset() * 60) });
        const w = b && b.status === "ready" ? (b.value || [])[0] : null;
        if (w) return done({ ok: true, balance: Number(w.balance) || 0, currency: w.currency || "CNY", via: "account", at: Date.now() });
      }
      return done({ ok: false, why: "no-source", at: Date.now() });
    } catch (e) { return done({ ok: false, why: String((e && e.message) || e), at: Date.now() }); }
  })();
}

let armed = null;
let armTimer = null;

function log(m) {
  try { appendFileSync(LOG, '[' + new Date().toISOString() + '] ' + m + '\n'); } catch {}
}

function spawnRestart(delaySeconds, reason) {
  const cfg = readConfig();
  if (!Number.isFinite(delaySeconds) || delaySeconds < 0) delaySeconds = cfg.preDelaySec;
  log('配置生效：' + cfg.configPath + '（存在=' + cfg.configExists + '，前摇=' + cfg.preDelaySec + 's，后摇=' + cfg.relaunchDelaySec + 's，体面等待=' + cfg.gracefulWaitSec + 's，restoreDraft=' + cfg.restoreDraft + '，autoSubmit=' + cfg.autoSubmit + '）');
  log('正要 spawn restart.ps1：延迟 ' + delaySeconds + 's，原因=' + JSON.stringify(reason) + '，脚本=' + RESTART_PS1);
  // 2026-12-05 踩坑：detached + powershell.exe 在本机直接起不来——PS 5.1 在 DETACHED_PROCESS 下秒退，
  // exit code 0、零日志、什么都没干（插件日志里只剩一句 restart.ps1 已退出 code=0）。
  // 改成 detached 的 cmd.exe 代启：cmd 会脱离宿主 job 存活，等 powershell 跑完再退出。
  const safeReason = String(reason).replace(/"/g, "'");
  // 2026-12-05：带上工作票标记，脚本据此在日志里区分「工具触发」与「手工跑脚本」
  const ticket = 'restart_dsh@' + new Date().toISOString();
  log('工作票标记：' + ticket);
  const child = spawn(
    'cmd.exe',
    ['/c', 'powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', RESTART_PS1,
     '-DelaySeconds', String(delaySeconds), '-RelaunchDelay', String(cfg.relaunchDelaySec), '-GracefulWait', String(cfg.gracefulWaitSec),
     '-Reason', safeReason, '-RelaunchScript', RELAUNCH_PS1,
     '-FromTicket', ticket],
    { detached: true, stdio: 'ignore', windowsHide: true },
  );
  child.on('error', (e) => log('spawn 出错：' + (e && e.message ? e.message : e)));
  child.on('exit', (code, sig) => log('restart.ps1 已退出 code=' + code + ' signal=' + sig));
  child.unref();
  log('spawn 成功，子进程 pid=' + child.pid);
}

function fire(reason, via, delaySeconds = -1) {
  if (armTimer) { clearTimeout(armTimer); armTimer = null; }
  try {
    log('触发重启（' + via + '），原因=' + JSON.stringify(reason));
    spawnRestart(delaySeconds, reason);
  } catch (err) {
    log('拉起重启脚本失败：' + (err && err.message ? err.message : err));
  }
}

const PERMIT = [
  ['dataSaved', '要交付的东西都已落盘（本次没有需要落盘的内容，签 true 也算合规）'],
  ['outputDone', '这一轮要说的话已写完（重启会掐断未发出的回复）'],
  ['pendingWritten', '已经判断过要不要留接续记录：需要就写了，不需要也签 true'],
];

function permitText() {
  return '这是一张工作票：三项由调用者自检后签字，不是机器核对事实。\n'
    + PERMIT.map((p, i) => ('  ' + (i + 1) + ') ' + p[0] + ' — ' + p[1])).join('\n');
}

// ── 0.4.0：客户端半要读接续记录，走宿主同源 HTTP（做法参照 meow-memory lib/index.js:5693-5710）
function registerPendingRoute(ctx) {
  const ROUTE_PATH = '/dsh-restart/pending';
  const snapshot = () => {
    const cfg = readConfig();
    let rec = null;
    try { rec = readPending(); } catch {}
    return {
      pluginVersion: pluginVersion(),
      restoreDraft: cfg.restoreDraft,
      autoSubmit: cfg.autoSubmit,
      autoSubmitValleyOnly: cfg.autoSubmitValleyOnly,
  noonValley: cfg.noonValley,
  nightValley: cfg.nightValley,
      restoreDefaultText: cfg.restoreDefaultText,
      pendingTtlMinutes: cfg.pendingTtlMinutes,
      coldKeepDays: cfg.coldKeepDays,
      coldCount: (() => { try { return listCold().length; } catch { return 0; } })(),
      budgetYuan: cfg.budgetYuan,
      balanceYuan: liveBalance && liveBalance.ok ? liveBalance.balance : 0,
      balanceAt: liveBalance && liveBalance.at ? liveBalance.at : 0,
      lowBalanceStopYuan: cfg.lowBalanceStopYuan,
      guardLevel: cfg.guardLevel,
      guardMaxPerHour: cfg.guardMaxPerHour,
      guardSameContentHours: cfg.guardSameContentHours,
      offPeakEnabled: cfg.offPeakEnabled,
      offPeakStart: cfg.offPeakStart,
      offPeakEnd: cfg.offPeakEnd,
      costPerRoundYuan: cfg.costPerRoundYuan,
      pricingMode: cfg.pricingMode,
      coldWakePhrases: cfg.coldWakePhrases,
      peakInputPerM: cfg.peakInputPerM,
      peakCacheReadPerM: cfg.peakCacheReadPerM,
      peakOutputPerM: cfg.peakOutputPerM,
      offPeakInputPerM: cfg.offPeakInputPerM,
      offPeakCacheReadPerM: cfg.offPeakCacheReadPerM,
      offPeakOutputPerM: cfg.offPeakOutputPerM,
      hasPending: !!rec,
      pendingId: rec ? rec.id : null,
      restartArmed: armed !== null,
      pending: rec ? String(rec.pending || '') : '',
      createdAt: rec ? rec.createdAt : null,
      reason: rec ? rec.reason : null,
      workspace: rec ? rec.cwd : null,
    };
  };
  const handler = (req, res) => {
    const send = (code, obj) => {
      try {
        res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify(obj));
      } catch {}
    };
    const origin = req && req.headers ? req.headers.origin : undefined;
    if (origin && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) return send(403, { error: 'origin not allowed' });
    if (req && String(req.method).toUpperCase() === 'POST') {
      let raw = '';
      req.on('data', (c) => { if (raw.length < 8192) raw += c; });
      req.on('end', () => {
        let body = {};
        try { body = JSON.parse(raw || '{}'); } catch {}
        if (body && body.consume === true) {
          const rec = readPending();
          const removed = clearPending({ id: (body && body.id) || (rec && rec.id) });
          const had = removed.length > 0;
          const r = removeAgentsBlock((removed[0] && removed[0].cwd) || (rec && rec.cwd) || process.cwd());
          log('客户端已消费接续记录：id=' + ((body && body.id) || (rec && rec.id) || '-') + '，had=' + had + '，AGENTS.md 清理=' + (r.ok ? (r.deleted ? '整文件已删' : '已删标记块') : ('失败：' + r.reason)));
          return send(200, { ok: true, cleared: had });
        }
        return send(200, { ok: true });
      });
      return;
    }
    // 0.10.0：冷备唤醒用 —— ?cold=1 把还留着的冷备列出来（只读，不消费）
    let q = {};
    try { q = Object.fromEntries(new URL(String(req.url || ''), 'http://127.0.0.1').searchParams); } catch {}
    if (q.cold === '1' || q.cold === 'true') {
      let cold = [];
      try {
        cold = listCold().map((r) => ({
          id: r.id, pending: r.pending, reason: r.reason, cwd: r.cwd,
          createdAt: r.createdAt, sessionId: r.sessionId || '',
          ageMs: Date.now() - Number(r.createdAt || 0),
        }));
      } catch {}
      return send(200, { ok: true, cold, coldKeepDays: readConfig().coldKeepDays });
    }
    send(200, snapshot());
  };
  const attempt = (n) => {
    try {
      const ws = ctx.get && ctx.get('webServer');
      if (ws && typeof ws.register === 'function') {
        const route = { kind: 'exact', path: ROUTE_PATH, handler };
        try {
          if (typeof ctx.effect === 'function') ctx.effect(() => ws.register(route));
          else ws.register(route);
          log('已注册客户端接口 ' + ROUTE_PATH);
          return;
        } catch (e) { log('注册客户端接口失败：' + (e && e.message ? e.message : e)); return; }
      }
    } catch (e) { log('取 webServer 出错：' + (e && e.message ? e.message : e)); }
    if (n < 20) setTimeout(() => attempt(n + 1), 1500);
    else log('客户端接口放弃注册：webServer 一直不可用');
  };
  attempt(0);
}

function registerConfigRoute(ctx) {
  const ROUTE_PATH = '/dsh-restart/config';
  const handler = (req, res) => {
    const send = (code, obj) => {
      try {
        res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify(obj));
      } catch {}
    };
    const origin = req && req.headers ? req.headers.origin : undefined;
    if (origin && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) return send(403, { error: 'origin not allowed' });
    const method = String((req && req.method) || 'GET').toUpperCase();
    if (method === 'GET') {
      const cfg = readConfig();
      return send(200, { config: cfg, path: cfg.configPath, configExists: cfg.configExists, version: pluginVersion() });
    }
    if (method !== 'POST') return send(405, { error: 'method not allowed' });
    let raw = '';
    req.on('data', (c) => { if (raw.length < 16384) raw += c; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch (e) { return send(400, { error: 'JSON 解析失败' }); }
      const r = body && body.reset === true ? saveConfig(DEFAULTS) : saveConfig(body);
      log('设置面板保存配置：ok=' + r.ok + (r.ok ? '，文件=' + r.config.configPath : '，错误=' + r.error));
      if (!r.ok) return send(400, { error: r.error });
      try { ensureDirs(); } catch {}
      return send(200, { ok: true, config: r.config, path: r.config.configPath });
    });
    return undefined;
  };
  const attempt = (n) => {
    try {
      const ws = ctx.get && ctx.get('webServer');
      if (ws && typeof ws.register === 'function') {
        const route = { kind: 'exact', path: ROUTE_PATH, handler };
        try {
          if (typeof ctx.effect === 'function') ctx.effect(() => ws.register(route));
          else ws.register(route);
          log('已注册设置接口 ' + ROUTE_PATH);
          return;
        } catch (e) { log('注册设置接口失败：' + (e && e.message ? e.message : e)); return; }
      }
    } catch (e) { log('取 webServer 出错（config）：' + (e && e.message ? e.message : e)); }
    if (n < 20) setTimeout(() => attempt(n + 1), 1500);
    else log('设置接口放弃注册：webServer 一直不可用');
  };
  attempt(0);
}
// 生成脚本版：把插件自带的 scripts/* 同步到 $DSH_HOME\restart-dsh\scripts\。
// 脚本版和插件版读同一份 config.json、用同一个 pending 目录，所以两边记录互相看得见。
// 每次 apply 都同步一次（插件升级后脚本版跟着升级）；面板按钮会强制再写一遍。
function syncScripts(only) {
  const src = join(here, 'scripts');
  const dst = join(restartRoot(), 'scripts');
  try { mkdirSync(dst, { recursive: true }); } catch {}
  const copied = [];
  let names = [];
  try { names = readdirSync(src); } catch { return { ok: false, dir: dst, copied, why: '插件包里没有 scripts 目录' }; }
  for (const name of names) {
    if (only && name !== only) continue;
    const from = join(src, name);
    try {
      if (!statSync(from).isFile()) continue;
      copyFileSync(from, join(dst, name));
      copied.push(name);
    } catch (e) { log('同步脚本版失败 ' + name + '：' + (e && e.message ? e.message : e)); }
  }
  if (only && !copied.length) return { ok: false, dir: dst, copied, why: '插件包里没有这个脚本：' + only };
  return { ok: true, dir: dst, copied };
}

function registerScriptRoute(ctx) {
  const ROUTE_PATH = '/dsh-restart/gen-script';
  const handler = (req, res) => {
    const send = (code, obj) => {
      try {
        res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify(obj));
      } catch {}
    };
    const origin = req && req.headers ? req.headers.origin : undefined;
    if (origin && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) return send(403, { error: 'origin not allowed' });
    const method = String((req && req.method) || 'GET').toUpperCase();
    if (method !== 'POST') return send(405, { error: 'method not allowed' });
    let raw = '';
    req.on('data', (b) => { if (raw.length < 4096) raw += b.toString('utf8'); });
    req.on('end', () => {
      let body = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch {}
      const only = body && typeof body.file === 'string' && body.file.trim() ? body.file.trim() : '';
      if (only && !/^[A-Za-z0-9._-]+\.(ps1|cmd|bat|mjs|js)$/.test(only)) return send(400, { ok: false, why: '文件名不合法' });
      const r = syncScripts(only || undefined);
      if (!r.ok) return send(500, r);
      log((only ? '更新脚本：' : '生成脚本版：') + r.dir + '（' + r.copied.length + ' 个文件）');
      return send(200, { ok: true, dir: r.dir, files: r.copied });
    });
  };
  const attempt = (n) => {
    let ws;
    try { ws = ctx.get && ctx.get('webServer'); } catch (e) {}
    if (ws && typeof ws.register === 'function') {
      const route = { kind: 'exact', path: ROUTE_PATH, handler };
      try {
        if (typeof ctx.effect === 'function') ctx.effect(() => ws.register(route)); else ws.register(route);
        log('已注册生成脚本版接口 ' + ROUTE_PATH);
        return;
      } catch (e) { log('生成脚本版接口注册失败：' + (e && e.message ? e.message : e)); return; }
    }
    if (n < 20) setTimeout(() => attempt(n + 1), 1500); else log('生成脚本版接口放弃注册：webServer 一直不可用');
  };
  attempt(0);
}

// 0.10.7：「更新」按钮先列 restart-dsh\scripts 里已有哪些脚本，用户点哪个就重写哪个。
function registerScriptsListRoute(ctx) {
  const ROUTE_PATH = '/dsh-restart/scripts';
  const handler = (req, res) => {
    const send = (code, obj) => {
      try {
        res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify(obj));
      } catch {}
    };
    const origin = req && req.headers ? req.headers.origin : undefined;
    if (origin && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) return send(403, { error: 'origin not allowed' });
    const dir = join(restartRoot(), 'scripts');
    let files = [];
    try {
      files = readdirSync(dir).filter((n) => /\.(ps1|cmd|bat)$/i.test(n)).sort();
    } catch {}
    return send(200, { ok: true, dir, files });
  };
  const attempt = (n) => {
    let ws;
    try { ws = ctx.get && ctx.get('webServer'); } catch (e) {}
    if (ws && typeof ws.register === 'function') {
      const route = { kind: 'exact', path: ROUTE_PATH, handler };
      try {
        if (typeof ctx.effect === 'function') ctx.effect(() => ws.register(route)); else ws.register(route);
        log('已注册脚本列表接口 ' + ROUTE_PATH);
        return;
      } catch (e) { log('脚本列表接口注册失败：' + (e && e.message ? e.message : e)); return; }
    }
    if (n < 20) setTimeout(() => attempt(n + 1), 1500); else log('脚本列表接口放弃注册：webServer 一直不可用');
  };
  attempt(0);
}

// 0.9.7：「重新读取」改成读脚本版设置。
// 跑脚本自己的 Get-DshRestartConfig（dsh-restart-read-config.ps1），只把脚本真正用到的那几项回给面板；
// 面板上插件专用的项（回填强度、自动发送、额度、低余额阈值）不跟着变，免得一次重读把用户还没保存的编辑抹掉。
const SCRIPT_SETTING_KEYS = ['preDelaySec', 'relaunchDelaySec', 'gracefulWaitSec', 'pendingTtlMinutes', 'coldKeepDays', 'exePath', 'pendingPath'];
function readScriptConfig(pickFile) {
  return new Promise((resolve) => {
    const dir = join(restartRoot(), 'scripts');
    const chosen = pickFile && /^[A-Za-z0-9._-]+\.(ps1|cmd|bat|mjs|js)$/.test(pickFile) ? pickFile : '';
    const file = join(dir, 'dsh-restart-read-config.ps1');
    if (!existsSync(file)) { resolve({ ok: false, why: '脚本版还没生成，先点「生成」' }); return; }
    if (chosen && !existsSync(join(dir, chosen))) { resolve({ ok: false, why: '找不到脚本 ' + chosen }); return; }
    let child;
    try {
      child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file], { windowsHide: true });
    } catch (e) { resolve({ ok: false, why: '启动 PowerShell 失败：' + String((e && e.message) || e) }); return; }
    let out = '';
    let err = '';
    let settled = false;
    const done = (obj) => { if (settled) return; settled = true; try { clearTimeout(timer); } catch {} resolve(obj); };
    const timer = setTimeout(() => { try { child.kill(); } catch {} done({ ok: false, why: '读脚本版设置超时（15 秒）' }); }, 15000);
    child.stdout.on('data', (d) => { if (out.length < 65536) out += d; });
    child.stderr.on('data', (d) => { if (err.length < 4096) err += d; });
    child.on('error', (e) => done({ ok: false, why: String((e && e.message) || e) }));
    child.on('exit', (code) => {
      if (code !== 0) return done({ ok: false, why: '脚本版退出码 ' + code + '：' + ((err.trim() || out.trim()).slice(0, 160)) });
      const line = String(out).split(/\r?\n/).map((s) => s.trim()).find((s) => s.startsWith('{'));
      let cfg = null;
      try { cfg = JSON.parse(line); } catch (e) {}
      if (!cfg) return done({ ok: false, why: '脚本版没返回 JSON：' + out.trim().slice(0, 160) });
      const picked = {};
      for (const k of SCRIPT_SETTING_KEYS) if (Object.prototype.hasOwnProperty.call(cfg, k)) picked[k] = cfg[k];
      log('脚本版设置已读出：' + JSON.stringify(picked));
      done({ ok: true, file: chosen, config: picked, configPath: cfg.configPath, configExists: !!cfg.configExists });
    });
  });
}

function registerScriptConfigRoute(ctx) {
  const ROUTE_PATH = '/dsh-restart/script-config';
  const handler = (req, res) => {
    const send = (code, obj) => {
      try {
        res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify(obj));
      } catch {}
    };
    const origin = req && req.headers ? req.headers.origin : undefined;
    if (origin && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) return send(403, { error: 'origin not allowed' });
    const method = String((req && req.method) || 'GET').toUpperCase();
    if (method !== 'GET') return send(405, { error: 'method not allowed' });
    let pickFile = '';
    try { pickFile = new URL(String(req.url || ''), 'http://127.0.0.1').searchParams.get('file') || ''; } catch {}
    readScriptConfig(pickFile).then((r) => send(r.ok ? 200 : 500, r)).catch((e) => send(500, { ok: false, why: String((e && e.message) || e) }));
  };
  const attempt = (n) => {
    let ws;
    try { ws = ctx.get && ctx.get('webServer'); } catch (e) {}
    if (ws && typeof ws.register === 'function') {
      const route = { kind: 'exact', path: ROUTE_PATH, handler };
      try {
        if (typeof ctx.effect === 'function') ctx.effect(() => ws.register(route)); else ws.register(route);
        log('已注册脚本版设置接口 ' + ROUTE_PATH);
        return;
      } catch (e) { log('脚本版设置接口注册失败：' + (e && e.message ? e.message : e)); return; }
    }
    if (n < 20) setTimeout(() => attempt(n + 1), 1500); else log('脚本版设置接口放弃注册：webServer 一直不可用');
  };
  attempt(0);
}

// 0.9.8：用量估算接口。面板靠它把「每轮估算」从固定值换成会话日志里的真实用量。
// 读的是最近写过的那份 session.v4.jsonl.zstd（单机单用户 = 当前会话），结果缓存 30 秒，别每次刷新都解压 4MB。
// 0.10.3：接续记录里写上「本轮消耗的 token」，供跨会话重新估计用。
function attachRoundUsage(rec, sessionId) {
  try {
    if (!rec || !rec.path) return;
    const cfg = readConfig();
    const ur = usageReport(cfg, sessionId);
    const rs = (ur && ur.rounds) ? ur.rounds : [];
    const last = rs.length ? rs[rs.length - 1] : null;
    if (!last) return;
    rec.usage = {
      input: Number(last.input) || 0,
      cacheRead: Number(last.cacheRead) || 0,
      output: Number(last.output) || 0,
      model: ur.model || '',
      peak: !!last.peak,
      at: Number(last.time) || Date.now(),
    };
    // 0.10.6：元的部分只放在接续记录里，跟本会话的限额做比较（面板上的 token 行不再折算成钱）。
    try {
      const b = budgetReport(cfg, sessionId);
      const each = Number(ur.avgYuan) || 0;
      const remain = b && b.ok ? Number(b.remainYuan) || 0 : 0;
      const limit = b && b.ok ? Number(b.limitYuan) || 0 : 0;
      rec.cost = {
        eachYuan: each,
        rounds: (ur.avg && ur.avg.rounds) || 0,
        limitYuan: limit,
        spentYuan: b && b.ok ? Number(b.spentYuan) || 0 : 0,
        remainYuan: remain,
        times: each > 0 && limit > 0 ? Math.floor(remain / each) : -1,
      };
    } catch (e) { log('接续记录附开销失败：' + ((e && e.message) || e)); }
    writeFileSync(rec.path, JSON.stringify(rec, null, 2), 'utf8');
  } catch (e) { log('接续记录附 token 用量失败：' + ((e && e.message) || e)); }
}

function registerUsageRoute(ctx) {
  const ROUTE_PATH = '/dsh-restart/usage';
  let cache = { at: 0, key: '', data: null };
  const handler = async (req, res) => {
    const send = (code, obj) => {
      try {
        res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify(obj));
      } catch {}
    };
    const origin = req && req.headers ? req.headers.origin : undefined;
    if (origin && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) return send(403, { error: 'origin not allowed' });
    if (String((req && req.method) || 'GET').toUpperCase() !== 'GET') return send(405, { error: 'method not allowed' });
    let sessionId = '';
    try {
      const u = new URL(String(req.url || ''), 'http://127.0.0.1');
      sessionId = u.searchParams.get('session') || '';
    } catch {}
    const cfg = readConfig();
    const key = sessionId + '|' + cfg.usageRounds + '|' + cfg.pricingMode + '|'
      + [cfg.peakInputPerM, cfg.peakCacheReadPerM, cfg.peakOutputPerM, cfg.offPeakInputPerM, cfg.offPeakCacheReadPerM, cfg.offPeakOutputPerM].join(',');
    const now = Date.now();
    if (cache.data && cache.key === key && now - cache.at < 30000) return send(200, cache.data);
    // 0.10.0：官方价表（本地缓存 6 小时）；认不出当前模型时强制拉一次文档，拉到就用文档里的价
    let book = null;
    let pb = null;
    try { pb = await loadPriceBook(); } catch (e) { pb = { ok: false, why: (e && e.message) || String(e) }; }
    if (pb && pb.ok) book = pb.book;
    let r;
    try { r = usageReport(cfg, sessionId, book); } catch (e) { r = { ok: false, why: (e && e.message) || String(e) }; }
    if (r && r.ok && r.priceSource === 'unknown' && cfg.pricingMode !== 'manual') {
      try { pb = await loadPriceBook({ force: true }); } catch (e) { pb = { ok: false, why: (e && e.message) || String(e) }; }
      if (pb && pb.ok) {
        book = pb.book;
        try { r = usageReport(cfg, sessionId, book); } catch (e) { r = { ok: false, why: (e && e.message) || String(e) }; }
        if (r && r.priceSource === 'official') log('未知模型 ' + (r.model || '') + ' 已从官方文档取价并写入缓存（' + Object.keys(book).join(', ') + '）');
        else log('未知模型 ' + (r && r.model ? r.model : '') + '：文档里也没有，先按 0.5 元/轮兜底');
      } else {
        log('未知模型取价失败：' + ((pb && pb.why) || '未知原因'));
      }
    }
    cache = { at: now, key, data: r };
    log('用量估算：ok=' + r.ok + (r.ok ? '，模型=' + (r.model || '?') + '，价源=' + r.priceSource + '，轮数=' + (r.avg ? r.avg.rounds : 0) + '，平均 ' + (r.avgYuan || 0) + ' 元/轮' : '，' + (r.why || '')));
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

// 0.10.3：重新估计。跨会话按时间抓接续文件里记下的 token 用量，逐条折算并返回计算过程。
function registerReestimateRoute(ctx) {
  const ROUTE_PATH = '/dsh-restart/reestimate';
  const handler = async (req, res) => {
    const send = (code, obj) => {
      try {
        res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify(obj));
      } catch {}
    };
    const origin = req && req.headers ? req.headers.origin : undefined;
    if (origin && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) return send(403, { error: 'origin not allowed' });
    if (String((req && req.method) || 'GET').toUpperCase() !== 'GET') return send(405, { error: 'method not allowed' });
    const cfg = readConfig();
    let book = null;
    try { const pb = await loadPriceBook(); if (pb && pb.ok) book = pb.book; } catch {}
    let r;
    try { r = pendingCosts(cfg, book); } catch (e) { r = { ok: false, why: (e && e.message) || String(e) }; }
    log('重新估计：' + (r && r.ok ? ('抓到的轮数=' + r.count + '，合计 ' + r.totalYuan.toFixed(3) + ' 元') : ('失败 ' + ((r && r.why) || ''))));
    send(r && r.ok ? 200 : 500, r);
  };
  const attempt = (n) => {
    try {
      const ws = ctx.get && ctx.get('webServer');
      if (ws && typeof ws.register === 'function') {
        const route = { kind: 'exact', path: ROUTE_PATH, handler };
        try {
          if (typeof ctx.effect === 'function') ctx.effect(() => ws.register(route));
          else ws.register(route);
          log('已注册重新估计接口 ' + ROUTE_PATH);
          return;
        } catch (e) { log('注册重新估计接口失败：' + (e && e.message ? e.message : e)); return; }
      }
    } catch (e) { log('取 webServer 出错（reestimate）：' + (e && e.message ? e.message : e)); }
    if (n < 20) setTimeout(() => attempt(n + 1), 1500);
    else log('重新估计接口放弃注册：webServer 一直不可用');
  };
  attempt(0);
}

// 0.10.9：GitHub 点星状态。宿主有 GitHub token 时问 API，没有就 ok=false（面板按空心星处理）。
// 0.10.10：没配环境变量时，去 gh CLI 和系统 git 凭据管理器里找 token —— 用户的星是在
// 浏览器里点的，插件必须能读到同一份登录态，否则永远显示空心。
function readGithubToken() {
  const env = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
  if (env) return env;
  try {
    const p = join(homedir(), 'AppData', 'Roaming', 'gh', 'hosts.yml');
    if (existsSync(p)) {
      const m = readFileSync(p, 'utf8').match(/oauth_token:\s*(\S+)/);
      if (m) return m[1];
    }
  } catch {}
  try {
    const r = spawnSync('git', ['credential', 'fill'], {
      input: 'protocol=https\nhost=github.com\n\n',
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
      encoding: 'utf8',
      timeout: 5000,
    });
    if (r && r.status === 0 && r.stdout) {
      const m = r.stdout.match(/^password=(.+)$/m);
      if (m) return m[1].trim();
    }
  } catch {}
  return '';
}

function registerStarRoute(ctx) {
  const ROUTE_PATH = '/dsh-restart/starred';
  const REPO = 'artknghts/dsh-restart';
  const handler = async (req, res) => {
    const send = (code, obj) => {
      try {
        res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify(obj));
      } catch {}
    };
    const origin = req && req.headers ? req.headers.origin : undefined;
    if (origin && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) return send(403, { error: 'origin not allowed' });
    if (String((req && req.method) || 'GET').toUpperCase() !== 'GET') return send(405, { error: 'method not allowed' });
    const token = readGithubToken();
    let ok = false, starred = false, why = '';
    if (!token) why = '没有 GitHub 凭据（环境变量 / gh CLI / git 凭据管理器都没找到）';
    else {
      try {
        const r = await fetch('https://api.github.com/user/starred/' + REPO, {
          headers: {
            authorization: 'Bearer ' + token,
            accept: 'application/vnd.github+json',
            'user-agent': 'dsh-restart',
          },
          signal: AbortSignal.timeout(6000),
        });
        if (r.status === 204) { ok = true; starred = true; }
        else if (r.status === 404) { ok = true; starred = false; }
        else why = 'PAT 无点星权限（HTTP ' + r.status + '），改用公开列表判断';
      } catch (e) { why = '令牌查询失败：' + ((e && e.message) || String(e)); }
    }
    // 0.10.10：细粒度 PAT 多半没有「Starring」权限（403），退回公开 stargazers 列表——
    // 星是公开的，看仓库主有没有出现在列表里就够了，不需要任何凭据。
    if (!ok) {
      try {
        const r2 = await fetch('https://api.github.com/repos/' + REPO + '/stargazers?per_page=100', {
          headers: {
            accept: 'application/vnd.github+json',
            'user-agent': 'dsh-restart',
            ...(token ? { authorization: 'Bearer ' + token } : {}),
          },
          signal: AbortSignal.timeout(6000),
        });
        if (r2.ok) {
          const arr = await r2.json();
          ok = true;
          starred = Array.isArray(arr) && arr.some((u) => String((u && u.login) || '').toLowerCase() === 'artknghts');
          why = starred ? '' : '公开列表里没有看到你的星（还没点或列表还没刷新）';
        } else why = 'HTTP ' + r2.status;
      } catch (e) { why = (e && e.message) || String(e); }
    }
    send(200, { ok, starred, repo: REPO, why });
  };
  const attempt = (n) => {
    try {
      const ws = ctx.get && ctx.get('webServer');
      if (ws && typeof ws.register === 'function') {
        const route = { kind: 'exact', path: ROUTE_PATH, handler };
        try {
          if (typeof ctx.effect === 'function') ctx.effect(() => ws.register(route));
          else ws.register(route);
          log('已注册点星状态接口 ' + ROUTE_PATH);
          return;
        } catch (e) { log('注册点星状态接口失败：' + (e && e.message ? e.message : e)); return; }
      }
    } catch (e) { log('取 webServer 出错（starred）：' + (e && e.message ? e.message : e)); }
    if (n < 20) setTimeout(() => attempt(n + 1), 1500);
    else log('点星状态接口放弃注册：webServer 一直不可用');
  };
  attempt(0);
}

// 0.10.0：会话级开销。窗口从用户最后一次亲手输入开始，按当前模型峰谷价把窗口内的轮次折成元。
function registerBudgetRoute(ctx) {
  const ROUTE_PATH = '/dsh-restart/budget';
  let cache = { at: 0, key: '', data: null };
  const handler = async (req, res) => {
    const send = (code, obj) => {
      try {
        res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify(obj));
      } catch {}
    };
    const origin = req && req.headers ? req.headers.origin : undefined;
    if (origin && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) return send(403, { error: 'origin not allowed' });
    if (String((req && req.method) || 'GET').toUpperCase() !== 'GET') return send(405, { error: 'method not allowed' });
    let sessionId = '';
    try { sessionId = new URL(String(req.url || ''), 'http://127.0.0.1').searchParams.get('session') || ''; } catch {}
    const cfg = readConfig();
    const key = sessionId + '|' + cfg.budgetYuan + '|' + cfg.pricingMode + '|'
      + [cfg.peakInputPerM, cfg.peakCacheReadPerM, cfg.peakOutputPerM, cfg.offPeakInputPerM, cfg.offPeakCacheReadPerM, cfg.offPeakOutputPerM].join(',');
    const now = Date.now();
    if (cache.data && cache.key === key && now - cache.at < 15000) return send(200, cache.data);
    let book = null;
    try { const pb = await loadPriceBook(); if (pb && pb.ok) book = pb.book; } catch {}
    let r;
    try { r = budgetReport(cfg, sessionId, { book }); } catch (e) { r = { ok: false, why: (e && e.message) || String(e) }; }
    cache = { at: now, key, data: r };
    log('会话开销：ok=' + r.ok + (r.ok ? '，窗口内 ' + r.rounds + ' 轮，' + r.spentYuan + ' / ' + r.limitYuan + ' 元' : '，' + (r.why || '')));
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
          log('已注册会话开销接口 ' + ROUTE_PATH);
          return;
        } catch (e) { log('注册会话开销接口失败：' + (e && e.message ? e.message : e)); return; }
      }
    } catch (e) { log('取 webServer 出错（budget）：' + (e && e.message ? e.message : e)); }
    if (n < 20) setTimeout(() => attempt(n + 1), 1500);
    else log('会话开销接口放弃注册：webServer 一直不可用');
  };
  attempt(0);
}

function registerOpenDirRoute(ctx) {
  const ROUTE_PATH = '/dsh-restart/open-pending-dir';
  const handler = (req, res) => {
    const send = (code, obj) => {
      try {
        res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify(obj));
      } catch {}
    };
    const origin = req && req.headers ? req.headers.origin : undefined;
    if (origin && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) return send(403, { error: 'origin not allowed' });
    const method = String((req && req.method) || 'GET').toUpperCase();
    if (method !== 'POST') return send(405, { error: 'method not allowed' });
    try {
      const cfg = readConfig();
      let dir = '';
      try { ensureDirs(); dir = pendingRoot(); mkdirSync(dir, { recursive: true }); } catch { dir = restartRoot(); }
      spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore' }).unref();
      log('打开接续目录：' + dir);
      return send(200, { ok: true, dir });
    } catch (e) {
      return send(500, { error: String((e && e.message) || e) });
    }
  };
  const attempt = (n) => {
    try {
      const ws = ctx.get && ctx.get('webServer');
      if (ws && typeof ws.register === 'function') {
        const route = { kind: 'exact', path: ROUTE_PATH, handler };
        try {
          if (typeof ctx.effect === 'function') ctx.effect(() => ws.register(route));
          else ws.register(route);
          log('已注册打开目录接口 ' + ROUTE_PATH);
          return;
        } catch (e) { log('注册打开目录接口失败：' + (e && e.message ? e.message : e)); return; }
      }
    } catch (e) { log('取 webServer 出错（open-dir）：' + (e && e.message ? e.message : e)); }
    if (n < 20) setTimeout(() => attempt(n + 1), 1500);
    else log('打开目录接口放弃注册：webServer 一直不可用');
  };
  attempt(0);
}
function serviceOf(ctx, name) {
  try { if (ctx && typeof ctx.get === 'function') { const s = ctx.get(name); if (s) return s; } } catch (e) {}
  return undefined;
}

// 0.7.0：余额来源照 dsh-theme-endfield 的两条路线——先用 API key 打官方接口，拿不到 key 才落到账号服务。
async function fetchApiKeyBalance(ctx) {
  const credentials = serviceOf(ctx, 'credentials');
  if (!credentials || typeof credentials.resolve !== 'function') return null;
  let cred = null;
  try { cred = await credentials.resolve('DEEPSEEK_API_KEY'); } catch (e) { return null; }
  if (!cred || !cred.value) return null;
  try {
    const res = await fetch('https://api.deepseek.com/user/balance', { headers: { Authorization: 'Bearer ' + cred.value }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return { ok: false, why: 'HTTP ' + res.status, via: 'api-key' };
    const data = await res.json();
    const infos = Array.isArray(data && data.balance_infos) ? data.balance_infos : [];
    const cny = infos.filter((w) => String(w.currency || '').toUpperCase() === 'CNY')[0] || infos[0];
    if (!cny) return { ok: false, why: 'balance_infos 里没有人民币钱包', via: 'api-key' };
    return { ok: true, currency: cny.currency, balance: Number(cny.total_balance), topped: Number(cny.topped_up_balance), granted: Number(cny.granted_balance), via: 'api-key' };
  } catch (e) { return { ok: false, why: String(e && e.message ? e.message : e), via: 'api-key' }; }
}

async function fetchAccountBalance(ctx) {
  const account = serviceOf(ctx, 'deepseekAccount');
  if (!account || typeof account.getBalance !== 'function') return { ok: false, why: '账号服务不在（没装 deepseek 账号插件）', via: 'account' };
  try {
    const r = await account.getBalance({ version: '0.2.0-rc.2', locale: 'zh-CN', timezoneOffsetSeconds: -(new Date()).getTimezoneOffset() * 60 });
    if (!r || r.status !== 'ready') return { ok: false, why: r && r.status ? String(r.status) : 'null', via: 'account' };
    const wallets = Array.isArray(r.value) ? r.value : [];
    const cny = wallets.filter((w) => String(w.currency || '').toUpperCase() === 'CNY')[0] || wallets[0];
    if (!cny) return { ok: false, why: '没有钱包数据', via: 'account' };
    return { ok: true, currency: cny.currency, balance: Number(cny.balance || cny.total_balance), via: 'account' };
  } catch (e) { return { ok: false, why: String(e && e.message ? e.message : e), via: 'account' }; }
}

function registerBalanceRoute(ctx) {
  const attempt = (n) => {
    let ws;
    try { ws = ctx.get && ctx.get('webServer'); } catch (e) {}
    if (ws && typeof ws.register === 'function') {
      const route = {
        kind: 'exact',
        path: '/dsh-restart/balance',
        handler: async (req, res) => {
          const send = (code, payload) => {
            res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
            res.end(JSON.stringify(payload));
          };
          let out = null;
          try { out = await fetchApiKeyBalance(ctx); } catch (e) { out = { ok: false, why: String(e && e.message ? e.message : e) }; }
          if (out === null) { out = await fetchAccountBalance(ctx); }
          log('读余额：' + JSON.stringify(out));
          return send(200, out);
        },
      };
      try {
        if (typeof ctx.effect === 'function') ctx.effect(() => ws.register(route)); else ws.register(route);
        log('已注册余额接口 /dsh-restart/balance');
        return;
      } catch (e) { log('余额接口注册失败：' + (e && e.message ? e.message : e)); }
    }
    if (n < 20) setTimeout(() => attempt(n + 1), 1500); else log('余额接口放弃注册：webServer 一直不可用');
  };
  attempt(0);
}


// ── 0.9.0：检查更新。只读 GitHub 的 releases/latest，和本机 package.json 里的版本比。
// 不做任何下载/安装——外行点一下只想得到一句「有没有新版、去哪下」。
function versionParts(v) {
  return String(v || '').replace(/^v/i, '').trim().split(/[.\-+]/).map((x) => {
    const n = parseInt(x, 10);
    return Number.isFinite(n) ? n : 0;
  });
}
function cmpVersion(a, b) {
  const x = versionParts(a);
  const y = versionParts(b);
  const len = Math.max(x.length, y.length);
  for (let i = 0; i < len; i += 1) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  return 0;
}

async function fetchLatestRelease() {
  try {
    const res = await fetch('https://api.github.com/repos/artknghts/dsh-restart/releases/latest', {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'dsh-restart-plugin' },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return { ok: false, why: 'HTTP ' + res.status + (res.status === 404 ? '（仓库还没发过 release）' : '') };
    const data = await res.json();
    const tag = String((data && (data.tag_name || data.name)) || '').replace(/^v/i, '').trim();
    if (!tag) return { ok: false, why: '返回里没有 tag_name' };
    return {
      ok: true,
      latest: tag,
      url: (data && data.html_url) || 'https://github.com/artknghts/dsh-restart/releases',
      publishedAt: (data && data.published_at) || '',
    };
  } catch (e) {
    return { ok: false, why: String(e && e.message ? e.message : e) };
  }
}

function registerUpdateRoute(ctx) {
  const ROUTE_PATH = '/dsh-restart/check-update';
  const handler = async (req, res) => {
    const send = (code, obj) => {
      try {
        res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify(obj));
      } catch {}
    };
    const origin = req && req.headers ? req.headers.origin : undefined;
    if (origin && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) return send(403, { error: 'origin not allowed' });
    const method = String((req && req.method) || 'GET').toUpperCase();
    if (method !== 'GET') return send(405, { error: 'method not allowed' });
    const current = pluginVersion();
    const r = await fetchLatestRelease();
    if (!r.ok) {
      log('检查更新失败：' + r.why);
      return send(200, { ok: false, why: r.why, current });
    }
    const diff = cmpVersion(r.latest, current);
    const out = { ok: true, current, latest: r.latest, hasUpdate: diff > 0, behind: diff < 0, url: r.url, publishedAt: r.publishedAt };
    log('检查更新：当前 ' + current + '，最新 ' + r.latest + '，hasUpdate=' + out.hasUpdate);
    return send(200, out);
  };
  const attempt = (n) => {
    let ws;
    try { ws = ctx.get && ctx.get('webServer'); } catch (e) {}
    if (ws && typeof ws.register === 'function') {
      const route = { kind: 'exact', path: ROUTE_PATH, handler };
      try {
        if (typeof ctx.effect === 'function') ctx.effect(() => ws.register(route)); else ws.register(route);
        log('已注册检查更新接口 ' + ROUTE_PATH);
        return;
      } catch (e) { log('检查更新接口注册失败：' + (e && e.message ? e.message : e)); return; }
    }
    if (n < 20) setTimeout(() => attempt(n + 1), 1500); else log('检查更新接口放弃注册：webServer 一直不可用');
  };
  attempt(0);
}

export function apply(ctx) {
  // 0.4.0：给客户端半开一个同源只读接口（读接续 / 消费后清理）
  registerPendingRoute(ctx);
  registerConfigRoute(ctx);
  registerOpenDirRoute(ctx);
  registerBalanceRoute(ctx);
  registerUpdateRoute(ctx);
  registerScriptRoute(ctx);
  registerScriptsListRoute(ctx);
  registerScriptConfigRoute(ctx);
  registerStarRoute(ctx);
  registerUsageRoute(ctx);
  registerBudgetRoute(ctx);
  registerReestimateRoute(ctx);
  try { mkdirSync(join(restartRoot(), 'pending'), { recursive: true }); } catch {}
  try {
    const s = syncScripts();
    if (s.ok) log('已同步脚本版：' + s.dir + '（' + s.copied.length + ' 个文件）');
  } catch (e) { log('同步脚本版失败：' + (e && e.message ? e.message : e)); }
  [2000, 8000, 20000, 60000].forEach((ms) => setTimeout(() => { if (!liveBalance || !liveBalance.ok) refreshLiveBalance(ctx); }, ms));
  if (liveTimer) clearInterval(liveTimer);
  liveTimer = setInterval(() => { refreshLiveBalance(ctx); }, 600000);
  log('apply() 被调用 (v' + pluginVersion() + ', pid ' + process.pid + ')');
  const reg = (def) => { try { ctx.tools.register(def); log('注册成功 ' + (def && def.name)); } catch (e) { log('注册失败 ' + (def && def.name) + ' : ' + (e && e.message ? e.message : e)); throw e; } };
  let startupNote = '';
  try {
    // 0.9.0：先把老的单文件记录迁进 hot/，再清过期冷备、把超时热备搬进冷备，
    // 最后按工作区把仍热着的接续分别注入各自的 AGENTS.md（多会话不会互相覆盖）。
    migrateLegacy();
    ensureDirs();
    const cold = purgeCold();
    if (!cold.skipped && cold.removed > 0) log('冷备清理：删掉 ' + cold.removed + ' 条超期记录');
    const moved = promoteExpired();
    if (moved.length > 0) log('热备超时转冷备：' + moved.length + ' 条');
    const byCwd = new Map();
    for (const rec of listHot()) {
      const cwd = rec.cwd || process.cwd();
      if (!byCwd.has(cwd)) byCwd.set(cwd, []);
      byCwd.get(cwd).push(rec);
    }
    for (const [cwd, recs] of byCwd) {
      const r = ensureAgentsBlock(cwd, recs);
      startupNote += (r.ok ? ('已把 ' + recs.length + ' 条待执行写入 ' + r.file) : ('待执行存在但写入失败：' + r.reason)) + '；';
    }
    if (startupNote) process.stderr.write('[dsh-restart] ' + startupNote + '\n');
  } catch (err) {
    process.stderr.write('[dsh-restart] 启动检查待执行失败：' + (err && err.message ? err.message : err) + '\n');
  }

  ctx.on('agent/turn-stopping', () => {
    log('turn-stopping 到达；armed=' + (armed ? 'yes' : 'no'));
    if (!armed) return;
    const a = armed;
    armed = null;
    fire(a.reason, 'turn-stopping 钩子');
  });

  reg(defineToolCompat({
    name: 'restart_dsh',
    description:
      '在本回合【结束时】重启 DSH：调用只做武装，等 agent/turn-stopping 后 10 秒才关进程、再过 20 秒拉起新实例，回复能正常发出。'
      + '兜底也保留：钩子没来时 20 秒后核对「本回合的最终输出是否已落盘」（读会话日志里的 turn/end 或收尾 assistant 消息），确认落盘才动手；没落盘就每 5 秒再看，最多 10 分钟，等不到只撤武装、不杀进程。'
      + '调用等价于签一张工作票——三项（dataSaved / outputDone / pendingWritten）必须由你自检后全部签 true；'
      + '某次本来就不需要落盘或不需要接续记录时，照样签 true（判断过、结论是"不需要"，与"没做"不同）。'
      + 'pending 可选：判定需要接续就写清楚；判定不需要就留空，会在记录里写明"本次无需接续"。',
    parameters: {
      dataSaved: { type: 'boolean', description: '工作票第1项：要交付的都已落盘，或本次无需落盘' },
      outputDone: { type: 'boolean', description: '工作票第2项：本轮要说的话已写完' },
      pendingWritten: { type: 'boolean', description: '工作票第3项：已判断过接续需求，需要就写了、不需要也算签过' },
      pending: { type: 'string', description: '需要接续时写清楚下一步；判定不需要可留空' },
      reason: { type: 'string', description: '为什么重启，写进日志' },
      cwd: { type: 'string', description: '把接续写进哪个工作区的 AGENTS.md，默认当前工作目录' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value === undefined || value === null ? '' : value) }] },
    execute: async (args = {}, exec) => {
      const signed = {
        dataSaved: args.dataSaved === true,
        outputDone: args.outputDone === true,
        pendingWritten: args.pendingWritten === true,
      };
      const missing = Object.keys(signed).filter((k) => signed[k] !== true);
      if (missing.length > 0) {
        return '拒绝武装：工作票没有签全（缺 ' + missing.join(', ') + '）。\n' + permitText();
      }
      const pendingText = String(args.pending || '').trim();
      const needContinuation = pendingText !== '';
      const reason = String(args.reason || '');
      // cwd 默认取“调用者所在会话的工作区”，取不到才退回 process.cwd()（后者是 profile 目录）
      const ctxInfo = execContext(exec);
      const cwd = String(args.cwd || ctxInfo.cwd || process.cwd());
      const finalPending = needContinuation ? pendingText : '（本次重启：判定无需接续。上一轮的上下文请查阅对话记录。）';
      let rec; let w;
      try { rec = writePending({ pending: finalPending, reason, cwd, sessionId: ctxInfo.sessionId }); }
      catch (e) { return '写入接续记录失败：' + (e && e.message ? e.message : e) + '\n（工作票未生效，也没有武装重启。）'; }
      attachRoundUsage(rec, ctxInfo.sessionId);
      try {
        const sameCwd = listHot().filter((r) => String(r.cwd || '').toLowerCase() === cwd.toLowerCase());
        w = ensureAgentsBlock(cwd, sameCwd.length > 0 ? sameCwd : [rec]);
      }
      catch (e) { w = { ok: false, reason: String(e && e.message ? e.message : e) }; }
      armed = { reason, cwd, at: Date.now(), sessionId: ctxInfo.sessionId, logPath: '' };
      // 兜底（保留，但不再盲杀）：20 秒后先核对「本回合的最终输出是否已落盘」。
      // 没落盘就每 5 秒再看一次，直到 10 分钟；到点还没看到就撤武装、只记日志，进程不动。
      // 这样即使 turn-stopping 钩子因为长回合来得晚，也不会在回复生成到一半时开枪。
      if (armTimer) clearTimeout(armTimer);
      const fallbackTick = () => {
        if (!armed) return;
        const a = armed;
                // 武装时记下的会话日志可能已经不再写入（前端另开了一个会话），
                // 这时改用最近在写的会话日志核对，否则永远等不到 turn/end。
                let useLog = a.logPath || findSessionLog(a.sessionId);
                try {
                  if (!useLog || statSync(useLog).mtimeMs < a.at - 60000) {
                    const fresh = newestSessionLog();
                    if (fresh) useLog = fresh;
                  }
                } catch (e) { try { const fresh = newestSessionLog(); if (fresh) useLog = fresh; } catch (e2) {} }
                a.logPath = useLog;
                const done = finalOutputAfter(a.logPath, a.at);
        if (done) {
          armed = null;
          log('兜底核对通过：本回合最终输出已落盘（' + (a.logPath ? a.logPath : '日志不可读') + '），按兜底触发。');
          fire(a.reason, '兜底（已核对输出落盘）');
          return;
        }
        if (Date.now() - a.at > FALLBACK_MAX_MS) {
          armed = null;
          log('兜底放弃：' + (FALLBACK_MAX_MS / 60000) + ' 分钟内一直没等到最终输出落盘（日志=' + (a.logPath || '找不到') + '），撤掉武装，进程不动。');
          return;
        }
        log('兜底核对：最终输出还没落盘，' + (FALLBACK_INTERVAL_MS / 1000) + ' 秒后再看。');
        armTimer = setTimeout(fallbackTick, FALLBACK_INTERVAL_MS);
        if (armTimer.unref) armTimer.unref();
      };
      armTimer = setTimeout(fallbackTick, FALLBACK_FIRST_MS);
      if (armTimer.unref) armTimer.unref();
      const now = new Date().toISOString();
      const lines = [
        '工作票已签（' + now + '）',
        '  [x] dataSaved',
        '  [x] outputDone',
        '  [x] pendingWritten',
        needContinuation ? '接续：已写入 ' + rec.path : '接续：判定无需接续（记录中已注明）',
        w.ok ? ('已注入 ' + w.file + '，重启后新会话可见。') : ('注入 AGENTS.md 失败：' + w.reason),
        '已武装：turn-stopping 后 10 秒关进程、20 秒后拉起；若钩子没来，20 秒后先核对「最终输出是否已落盘」，确认落盘才动手，最多等 10 分钟，等不到只撤武装不杀进程。反悔请调用 pending_clear。',
      ];
      if (startupNote) lines.push('（启动提示：' + startupNote + '）');
      return lines.join('\n');
    },
  }));

  reg(defineToolCompat({
    name: 'pending_read',
    description:
      '读上一次重启留下的接续记录。默认只读热备（未超时的）；cold=true 才读冷备——'
      + '只有在用户明确说「读取接续文件」时才传 cold。clear=true 时读完即清（同时删掉 AGENTS.md 里那段标记块）。',
    parameters: {
      clear: { type: 'boolean', description: '读完后是否清除，默认 false' },
      cold: { type: 'boolean', description: '读冷备（超时归档的那份）而不是热备；用户明确要「读取接续文件」时才传 true' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value === undefined || value === null ? '' : value) }] },
    execute: async (args = {}, exec) => {
      const info = execContext(exec);
      if (args.cold === true) {
        let cold = [];
        try { cold = listCold(); } catch {}
        if (cold.length === 0) return describe(null, { cold: true });
        if (args.clear === true) {
          let removed = [];
          try { removed = clearCold(); } catch {}
          return describeColdList(cold) + '\n\n（冷备已清掉 ' + removed.length + ' 条）';
        }
        return describeColdList(cold);
      }
      const rec = readPending({ cwd: info.cwd, sessionId: info.sessionId });
      const body = describe(rec);
      if (!rec) return body;
      if (args.clear === true) {
        const removed = clearPending({ id: rec.id });
        const r = removeAgentsBlock(rec.cwd || info.cwd || process.cwd());
        return body + ((removed.length > 0)
          ? (r.ok ? '\n\n（已清除记录与 AGENTS.md 里的标记块）' : ('\n\n（记录已清，但 AGENTS.md 清理失败：' + r.reason + '）'))
          : '\n\n（这条记录已经不在盘上了，可能被客户端先消费了）');
      }
      return body;
    },
  }));

  reg(defineToolCompat({
    name: 'pending_clear',
    description: '撤销尚未触发的重启武装，并清掉接续记录与 AGENTS.md 里那段标记块。',
    parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value === undefined || value === null ? '' : value) }] },
    execute: async (_args = {}, exec) => {
      const wasArmed = armed !== null;
      armed = null;
      if (armTimer) { clearTimeout(armTimer); armTimer = null; }
      const info = execContext(exec);
      let removed = [];
      try { removed = clearPending({ cwd: info.cwd || undefined }); } catch {}
      if (removed.length === 0) { try { removed = clearPending({ all: true }); } catch {} }
      const r = removeAgentsBlock((removed[0] && removed[0].cwd) || info.cwd || process.cwd());
      const parts = [wasArmed ? '已撤销重启武装。' : '当前没有已武装的重启。'];
      parts.push(removed.length > 0 ? ('接续记录已清 ' + removed.length + ' 条；AGENTS.md 清理=' + (r.ok ? (r.deleted ? '整文件已删' : '已删标记块') : ('失败：' + r.reason))) : '本来就没有接续记录。');
      return parts.join(' ');
    },
  }));
  // 诊断：注册完立刻回读这把 ctx 的注册表。若 definitions() 里看不到刚注册的三个，
  // 说明注册进了作用域外（scoped layer）——插件视角能注册、agent 视角看不见。
  try {
    const defs = ctx.tools.definitions ? ctx.tools.definitions() : null;
    if (defs) {
      const names = defs.map((d) => d && d.name);
      log('注册表回读：共 ' + names.length + ' 个，含自身=' + names.includes('restart_dsh') + '，全部=' + names.join(','));
    } else {
      log('注册表回读：definitions() 不可用');
    }
    log('self.get(global)=' + !!(ctx.tools.get && ctx.tools.get('restart_dsh')));
  } catch (e) {
    log('注册表回读出错：' + (e && e.message ? e.message : e));
  }
}
// 没有 default 导出：见文件顶部 inject 处的说明。
