// dsh-restart 1.2.0：红绿灯读取（依赖 dsh-bili-light）。
// 用途：重启后接续自动发送前，先问红绿灯能不能发——会话上下文还在加载 / 压缩代理没就绪时发，长会话会 400（CONTEXT_WINDOW_EXCEEDED）。
// 只看 dsh-bili-light 写的 D:\.dsh\bili-light\state.json（HTTP 路由要 bearer，读不到）：
//   可以发 = light === "green" && checking === false && (now - updatedAt) < 20000
// 超过 20 秒没更新 = 没把握 = 等。等了很久仍非绿就继续等，不绕过。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dshHome } from './pending.mjs';

export const LIGHT_FRESH_MS = 20000;

export function lightStatePath(home) {
  return join(home || dshHome(), 'bili-light', 'state.json');
}

// 纯判定：state 是解析后的 state.json（或 null）。
export function judgeLight(state, now) {
  const t = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  if (!state || typeof state !== 'object') {
    return {
      ok: true, ready: false, exists: false, light: 'unknown', checking: false,
      ageMs: null, updatedAt: 0, healthMs: 0, healthOk: false,
      why: '没有 bili-light 状态文件（红绿灯未就绪）',
    };
  }
  const updatedAt = Number(state.updatedAt) || 0;
  const ageMs = updatedAt > 0 ? (t - updatedAt) : null;
  const light = String(state.light || 'unknown');
  const checking = state.checking === true;
  const health = (state.health && typeof state.health === 'object') ? state.health : {};
  const healthMs = Number(health.ms) || 0;
  const healthOk = health.ok === true;
  const fresh = ageMs !== null && ageMs < LIGHT_FRESH_MS;
  const ready = light === 'green' && checking === false && fresh;
  let why = '';
  if (!ready) {
    const bits = [];
    if (light !== 'green') bits.push('light=' + light);
    if (checking) bits.push('checking=true');
    if (ageMs === null) bits.push('updatedAt 缺失');
    else if (!fresh) bits.push('age=' + ageMs + 'ms（超过 ' + LIGHT_FRESH_MS + 'ms 没更新）');
    why = bits.join(' ') || '红绿灯未就绪';
  }
  return {
    ok: true, ready, exists: true, light, checking, ageMs, updatedAt,
    healthMs, healthOk, why,
  };
}

export function readLight(home, now) {
  const file = lightStatePath(home);
  let state = null;
  try { state = JSON.parse(readFileSync(file, 'utf8')); } catch { state = null; }
  return Object.assign({ file, freshMs: LIGHT_FRESH_MS }, judgeLight(state, now));
}
