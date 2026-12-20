// dsh-restart 工作票控制器（1.1.0）
// 三件事：
//  ① 跨会话保活：A 会话签了工作票、自己这一回合结束后，如果别的会话（agents 里 status=running）
//     还在跑回合，就先不关进程；等全部空闲再开火，别把 B 的回复掐断。
//  ② 开火前体检：未完成的工具调用 / 输入框里未发送的草稿 / 新冒出来的子进程，由调用方注入 checkHealth。
//  ③ 阶段计时：把一次重启的各个时间点写进 $DSH_HOME/restart-dsh/last-cycle.json，
//     node 侧、脚本侧（restart.ps1 / relaunch.ps1）、客户端半各自往同一个文件里记一笔。
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { restartRoot } from './config.mjs';
import { eachRecord } from './usage.mjs';
import { finalOutputAfter } from './final-output.mjs';

export const FALLBACK_FIRST_MS = 20 * 1000;
export const FALLBACK_INTERVAL_MS = 5 * 1000;
export const FALLBACK_MAX_MS = 10 * 60 * 1000;
export const OTHER_WAIT_MS = 2000;
export const HEALTH_RETRY_MS = 2000;

// ── 阶段计时文件 ────────────────────────────────────────────────────────────
export function cycleFile() { return join(restartRoot(), 'last-cycle.json'); }

export function readCycle() {
  try { return JSON.parse(readFileSync(cycleFile(), 'utf8')); } catch { return null; }
}

export function writeCycle(c) {
  try {
    mkdirSync(restartRoot(), { recursive: true });
    writeFileSync(cycleFile(), JSON.stringify(c), 'utf8');
    return true;
  } catch { return false; }
}

export function beginCycle({ id, reason = '', sessionId = '', pendingId = '', armedAt = 0, triggerAt = Date.now(), health = null }) {
  const c = {
    id: String(id || ''),
    startedAt: Number(triggerAt) || Date.now(),
    reason: String(reason || ''),
    sessionId: String(sessionId || ''),
    pendingId: String(pendingId || ''),
    health: health || null,
    stages: {},
    failures: [],
  };
  if (armedAt) c.stages.armed = Number(armedAt);
  c.stages.trigger = Number(triggerAt) || Date.now();
  writeCycle(c);
  return c;
}

// 记一个时间点（同一个阶段只记第一次）
export function recordStage(name, at = Date.now()) {
  const c = readCycle();
  if (!c) return null;
  c.stages = c.stages || {};
  if (!Number.isFinite(Number(c.stages[name]))) c.stages[name] = Number(at) || Date.now();
  writeCycle(c);
  return c;
}

export function recordFailure(stage, why, at = Date.now()) {
  const c = readCycle();
  if (!c) return null;
  c.failures = Array.isArray(c.failures) ? c.failures : [];
  c.failures.push({ at: Number(at) || Date.now(), stage: String(stage || ''), why: String(why || '') });
  writeCycle(c);
  return c;
}

// 把 last-cycle 里的时间点算成各阶段耗时（秒，保留 1 位）；没记到或顺序不对返回 null
// 阶段时间点两种写法都要认：node 侧写毫秒数，PowerShell 侧写 ISO 字符串（'o' 格式，带时区）
export function stageMs(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  if (typeof v === 'string' && v.trim() !== '') {
    const t = v.trim();
    if (/^\d+(\.\d+)?$/.test(t)) return Number(t);
    return Date.parse(t);
  }
  return NaN;
}

export function cycleDurations(c) {
  const s = (c && c.stages) || {};
  const sec = (a, b) => {
    const x = stageMs(s[a]); const y = stageMs(s[b]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || y < x) return null;
    return Math.round((y - x) / 100) / 10;
  };
  return {
    preDelay: sec('trigger', 'closeStart'),
    exit: sec('closeStart', 'allExited'),
    postDelay: sec('allExited', 'relaunchStart'),
    launch: sec('relaunchStart', 'appSeen'),
    toWindow: sec('trigger', 'windowSeen'),
    toUi: sec('trigger', 'clientBoot'),
    inject: sec('clientBoot', 'pendingInjected'),
    submit: sec('pendingInjected', 'autoSubmitted'),
    total: sec('trigger', 'autoSubmitted') ?? sec('trigger', 'pendingInjected') ?? sec('trigger', 'clientBoot'),
  };
}

export function cycleSummary(c) {
  if (!c) return '';
  const d = cycleDurations(c);
  const f = (v) => (v === null ? '—' : (v + 's'));
  return '阶段计时：前摇 ' + f(d.preDelay) + ' / 退出 ' + f(d.exit) + ' / 后摇 ' + f(d.postDelay)
    + ' / 拉起 ' + f(d.launch) + ' / 触发到窗口 ' + f(d.toWindow) + ' / 触发到界面 ' + f(d.toUi)
    + ' / pending注入 ' + f(d.inject) + ' / 自动发送 ' + f(d.submit) + ' / 总计 ' + f(d.total);
}

// ── 会话日志：time >= sinceMs 的 tool/call 里还没等到 tool/result 的调用 ─────
export function unfinishedToolCalls(logFile, sinceMs) {
  if (!logFile) return [];
  const open = new Map();
  try {
    for (const j of eachRecord(logFile)) {
      const t = Number(j.time) || 0;
      if (t < sinceMs) continue;
      if (j.type === 'tool/call') {
        const d = j.data || {};
        const id = d.callId || d.id || '';
        if (id) open.set(String(id), { id: String(id), name: String(d.name || ''), time: t });
      } else if (j.type === 'tool/result') {
        const id = (j.data && j.data.message && j.data.message.toolCallId) || (j.data && j.data.toolCallId) || '';
        if (id) open.delete(String(id));
      }
    }
  } catch { /* 日志读不了就当没有 */ }
  return [...open.values()];
}

// ── 工作票控制器 ────────────────────────────────────────────────────────────
// opts: { log, fire(reason, via), getAgents() -> [{id,status}] | null, checkHealth(a) -> {ok, items, text},
//         findLog(sessionId) -> path, now(), firstMs, intervalMs, maxMs, otherWaitMs, healthRetryMs, setTimer, clearTimer }
export function createTicketController(opts = {}) {
  const log = opts.log || (() => {});
  const fire = opts.fire || (() => {});
  const getAgents = opts.getAgents || (() => null);
  const checkHealth = opts.checkHealth || (() => ({ ok: true, items: [], text: '通过' }));
  const findLog = opts.findLog || (() => '');
  const now = opts.now || (() => Date.now());
  const firstMs = Number.isFinite(opts.firstMs) ? opts.firstMs : FALLBACK_FIRST_MS;
  const intervalMs = Number.isFinite(opts.intervalMs) ? opts.intervalMs : FALLBACK_INTERVAL_MS;
  const maxMs = Number.isFinite(opts.maxMs) ? opts.maxMs : FALLBACK_MAX_MS;
  const otherWaitMs = Number.isFinite(opts.otherWaitMs) ? opts.otherWaitMs : OTHER_WAIT_MS;
  const healthRetryMs = Number.isFinite(opts.healthRetryMs) ? opts.healthRetryMs : HEALTH_RETRY_MS;
  const setTimer = opts.setTimer || ((fn, ms) => { const t = setTimeout(fn, ms); if (t && t.unref) t.unref(); return t; });
  const clearTimer = opts.clearTimer || ((t) => { if (t) clearTimeout(t); });

  let armed = null;

  function clearTimers(a) {
    if (!a) return;
    if (a.fallbackTimer) { clearTimer(a.fallbackTimer); a.fallbackTimer = null; }
    if (a.waitTimer) { clearTimer(a.waitTimer); a.waitTimer = null; }
  }

  function arm(init) {
    if (armed) { clearTimers(armed); armed = null; }
    const a = Object.assign({}, init, {
      at: now(),
      roundAt: now(),
      logPath: '',
      pendingId: init && init.pendingId ? String(init.pendingId) : '',
      ready: false,
      via: '',
      waitingOthers: false,
      waitedForOthers: false,
      healthOk: null,
      fallbackTimer: null,
      waitTimer: null,
      lastWaitLog: 0,
      lastWaitKey: '',
      lastHealthKey: '',
      lastHealthLog: 0,
    });
    armed = a;
    a.fallbackTimer = setTimer(() => fallbackTick(a), firstMs);
    return a;
  }

  function disarm(why) {
    if (!armed) return;
    const a = armed;
    clearTimers(a);
    armed = null;
    if (why) log(why);
  }

  function fallbackTick(a) {
    if (armed !== a) return;
    a.fallbackTimer = null;
    if (a.ready) return;
    let file = '';
    try { file = findLog(a.sessionId) || ''; } catch { file = ''; }
    if (file) a.logPath = file;
    let done = false;
    if (file) { try { done = finalOutputAfter(file, a.roundAt); } catch { done = false; } }
    if (done) {
      log('兜底核对通过：本会话最终输出已落盘（' + file + '），按兜底触发。');
      ownStopped(a, '兜底（已核对输出落盘）');
      return;
    }
    if (now() - a.roundAt > maxMs) {
      clearTimers(a);
      if (armed === a) armed = null;
      log('兜底放弃：' + (maxMs / 60000) + ' 分钟内一直没等到本会话的最终输出落盘（日志=' + (file || '找不到') + '），撤掉武装，进程不动。');
      return;
    }
    log('兜底核对：本会话最终输出还没落盘（日志=' + (file || '找不到') + '），' + (intervalMs / 1000) + ' 秒后再看。');
    a.fallbackTimer = setTimer(() => fallbackTick(a), intervalMs);
  }

  function ownStopped(a, via) {
    if (armed !== a || a.ready) return;
    if (a.fallbackTimer) { clearTimer(a.fallbackTimer); a.fallbackTimer = null; }
    a.ready = true;
    a.via = via || '';
    log('武装会话回合已结束（' + a.via + '），进入开火前检查');
    tryFire(a);
  }

  function runningOthers(a) {
    let list;
    try { list = getAgents(); } catch (e) { list = null; log('读 agents 服务出错：' + (e && e.message ? e.message : e)); }
    if (!Array.isArray(list)) return null;
    return list.filter((x) => x && x.id && x.id !== a.sessionId && x.status !== 'idle');
  }

  function scheduleWait(a) {
    if (a.waitTimer) return;
    a.waitTimer = setTimer(() => { a.waitTimer = null; tryFire(a); }, otherWaitMs);
  }

  function tryFire(a) {
    if (armed !== a || !a.ready) return;
    // ① 跨会话保活：别的会话还有回合在跑就等
    const others = runningOthers(a);
    if (others && others.length > 0) {
      const key = others.map((x) => x.id + ':' + (x.status || '')).sort().join(',');
      if (a.lastWaitKey !== key || now() - a.lastWaitLog > 30000) {
        log('跨会话保活：还有 ' + others.length + ' 个会话在跑（' + others.map((x) => x.id + '/' + (x.status || '?')).join('，') + '），先不关，等它们空闲。');
        a.lastWaitKey = key;
        a.lastWaitLog = now();
      }
      a.waitingOthers = true;
      a.waitedForOthers = true;
      scheduleWait(a);
      return;
    }
    if (a.waitingOthers) {
      log('跨会话保活：其它会话都已空闲，继续开火前检查。');
      a.waitingOthers = false;
      a.lastWaitKey = '';
    }
    // ② 开火前体检
    let h;
    try { h = checkHealth(a) || { ok: true, items: [], text: '通过' }; }
    catch (e) { h = { ok: true, items: [], text: '体检出错（' + (e && e.message ? e.message : e) + '），按通过处理' }; }
    const hkey = JSON.stringify({ ok: !!h.ok, items: h.items || [] });
    if (!h.ok) {
      if (a.lastHealthKey !== hkey || now() - a.lastHealthLog > 30000) {
        log('开火前体检未通过，暂缓：' + (h.text || hkey));
        a.lastHealthKey = hkey;
        a.lastHealthLog = now();
        a.healthOk = false;
      }
      scheduleWait(a);
      return;
    }
    if (a.lastHealthKey !== '' || a.healthOk !== null) log('开火前体检通过：' + (h.text || '通过'));
    else log('开火前体检通过：' + (h.text || '通过'));
    a.healthOk = true;
    a.health = h;
    // 开火
    const via = (a.via || '') + (a.waitedForOthers ? '（等其它会话空闲后）' : '');
    clearTimers(a);
    armed = null;
    log('工作票放行（' + via + '），开火。');
    try { fire(a.reason, via, -1, a); } catch (e) { log('fire 出错：' + (e && e.message ? e.message : e)); }
  }

  return {
    arm,
    disarm,
    cancel() {
      if (!armed) return false;
      disarm('已撤销重启武装（cancel）。');
      return true;
    },
    isArmed() { return !!armed; },
    current() { return armed; },
    // 事件入口：agent/turn-stopping（payload 里有 agent）
    onTurnStopping(payload) {
      const who = payload && payload.agent && payload.agent.id;
      if (!armed) { log('turn-stopping 到达（不是本票的）；armed=no'); return; }
      if (!who || who !== armed.sessionId) {
        log('turn-stopping 到达（会话 ' + (who || '?') + '），不是武装会话 ' + armed.sessionId + '，忽略。');
        return;
      }
      log('turn-stopping 到达（武装会话 ' + who + '）；armed=yes');
      ownStopped(armed, 'turn-stopping 钩子');
    },
    // 事件入口：agent/status（payload 里有 agent 和 status）
    onStatus(payload) {
      if (!armed) return;
      const a = armed;
      const who = payload && payload.agent && payload.agent.id;
      const status = payload && payload.status;
      if (who === a.sessionId && status === 'running' && a.ready) {
        // 武装会话在我们等其它会话 / 体检的时候又开了一个新回合：退回等回合结束，别掐新回复
        if (a.fallbackTimer) { clearTimer(a.fallbackTimer); a.fallbackTimer = null; }
        if (a.waitTimer) { clearTimer(a.waitTimer); a.waitTimer = null; }
        a.ready = false;
        a.via = '';
        a.roundAt = now();
        a.waitingOthers = false;
        a.lastWaitKey = '';
        a.lastHealthKey = '';
        a.healthOk = null;
        log('武装会话又进入新回合（status=running），暂缓开火，等这一回合结束。');
        a.fallbackTimer = setTimer(() => fallbackTick(a), firstMs);
        return;
      }
      if (a.ready && status === 'idle') tryFire(a);
    },
    onDisposed() {
      if (armed && armed.ready) tryFire(armed);
    },
    // 只读快照（给 /pending 的 restartArmed 等用）
    inspect() {
      if (!armed) return null;
      return {
        sessionId: armed.sessionId, at: armed.at, ready: armed.ready,
        waitingOthers: armed.waitingOthers, waitedForOthers: armed.waitedForOthers, via: armed.via,
      };
    },
  };
}
