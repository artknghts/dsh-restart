// 配置：$DSH_HOME/restart-dsh/config.json —— 工具版设置面板与脚本版手改的是同一份文件
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, isAbsolute, dirname } from 'node:path';
import { homedir } from 'node:os';

export const DEFAULTS = {
  preDelaySec: 10,
  relaunchDelaySec: 20,
  gracefulWaitSec: 5,
  restoreDraft: 'light',
  autoSubmit: 'off',
  autoSubmitValleyOnly: 'off',
  noonValley: 'on',
  nightValley: 'on',
  restoreDefaultText: '已重启',
  lowBalanceStopYuan: 0,
  pendingTtlHours: 0.5,
  coldKeepDays: 7,
  exePath: 'D:\\deepseek H\\DeepSeek Harness.exe',
  pendingPath: '',
  budgetYuan: 0,
  costPerRoundYuan: 0.5,
};

export function dshHome() {
  return process.env.DSH_HOME && process.env.DSH_HOME.trim() !== ''
    ? process.env.DSH_HOME
    : join(homedir(), '.dsh');
}

export function restartRoot() {
  return join(dshHome(), 'restart-dsh');
}

export function configPath() {
  return join(restartRoot(), 'config.json');
}

export function readConfig() {
  const out = { ...DEFAULTS };
  out.configPath = configPath();
  out.configExists = false;
  const p = configPath();
  const legacy = join(dshHome(), 'dsh-restart.config.json');
  if (!existsSync(p) && existsSync(legacy)) {
    try {
    mkdirSync(dirname(configPath()), { recursive: true }); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, readFileSync(legacy, 'utf8'), 'utf8'); } catch {}
  }
  if (!existsSync(p)) return out;
  try {
    mkdirSync(dirname(configPath()), { recursive: true });
    const raw = JSON.parse(readFileSync(p, 'utf8'));
    for (const k of ['preDelaySec', 'relaunchDelaySec', 'gracefulWaitSec', 'coldKeepDays']) {
      const v = Number(raw[k]);
      if (Number.isFinite(v) && v >= 0) out[k] = Math.floor(v);
    }
    // 热备时长允许小数（0.5 = 半小时），不能取整——取整会把它抹成 0，热备等于当场过期
    const ttl = Number(raw.pendingTtlHours);
    if (Number.isFinite(ttl) && ttl >= 0) out.pendingTtlHours = Math.round(ttl * 100) / 100;
    // 0.9.0 之前没有 coldKeepDays 字段，那种老配置里的 pendingTtlHours=6 是「过期就不回填」的老语义，
    // 直接套到热备上会变成 6 小时热窗。没有 coldKeepDays 就说明是老配置，把 6 迁到新语义的 0.5。
    if (!Object.prototype.hasOwnProperty.call(raw, 'coldKeepDays') && out.pendingTtlHours >= 6) {
      out.pendingTtlHours = DEFAULTS.pendingTtlHours;
    }
    for (const k of ['restoreDraft', 'autoSubmit', 'autoSubmitValleyOnly', 'noonValley', 'nightValley', 'restoreDefaultText', 'exePath', 'pendingPath']) {
      if (typeof raw[k] === 'string' && raw[k].trim() !== '') out[k] = raw[k].trim();
    }
    if (!['off', 'default', 'light', 'full'].includes(out.restoreDraft)) out.restoreDraft = 'off';
    if (!['off', 'on'].includes(out.autoSubmit)) out.autoSubmit = 'off';
    if (!['off', 'on'].includes(out.autoSubmitValleyOnly)) out.autoSubmitValleyOnly = 'off';
    if (!['off', 'on'].includes(out.noonValley)) out.noonValley = 'on';
    if (!['off', 'on'].includes(out.nightValley)) out.nightValley = 'on';
    for (const k of ['budgetYuan', 'costPerRoundYuan', 'lowBalanceStopYuan']) {
      const v = Number(raw[k]);
      if (Number.isFinite(v) && v >= 0) out[k] = v;
    }
    out.configExists = true;
  } catch {}
  return out;
}

export function resolvePendingPath(cfg = readConfig()) {
  if (cfg.pendingPath) return isAbsolute(cfg.pendingPath) ? cfg.pendingPath : join(dshHome(), cfg.pendingPath);
  return join(restartRoot(), 'pending', 'restart-pending.json');
}

export function saveConfig(patch) {
  const cur = readConfig();
  const next = {
    preDelaySec: cur.preDelaySec, relaunchDelaySec: cur.relaunchDelaySec, gracefulWaitSec: cur.gracefulWaitSec,
    restoreDraft: cur.restoreDraft, autoSubmit: cur.autoSubmit, autoSubmitValleyOnly: cur.autoSubmitValleyOnly,
    noonValley: cur.noonValley, nightValley: cur.nightValley,
    restoreDefaultText: cur.restoreDefaultText, pendingTtlHours: cur.pendingTtlHours, coldKeepDays: cur.coldKeepDays,
lowBalanceStopYuan: cur.lowBalanceStopYuan,
    budgetYuan: cur.budgetYuan, costPerRoundYuan: cur.costPerRoundYuan,
    exePath: cur.exePath, pendingPath: cur.pendingPath,
  };
  const src = patch && typeof patch === 'object' ? patch : {};
  for (const k of ['preDelaySec', 'relaunchDelaySec', 'gracefulWaitSec', 'coldKeepDays']) {
    const v = Number(src[k]);
    if (Number.isFinite(v) && v >= 0) next[k] = Math.floor(v);
  }
  const srcTtl = Number(src.pendingTtlHours);
  if (Number.isFinite(srcTtl) && srcTtl >= 0) next.pendingTtlHours = Math.round(srcTtl * 100) / 100;
  for (const k of ['budgetYuan', 'costPerRoundYuan', 'balanceYuan', 'lowBalanceStopYuan']) {
    const v = Number(src[k]);
    if (Number.isFinite(v) && v >= 0) next[k] = Math.round(v * 100) / 100;
  }
  for (const k of ['restoreDraft', 'autoSubmit', 'autoSubmitValleyOnly', 'noonValley', 'nightValley', 'restoreDefaultText', 'exePath', 'pendingPath']) {
    if (typeof src[k] === 'string') next[k] = src[k].trim();
  }
  if (!['off', 'default', 'light', 'full'].includes(next.restoreDraft)) return { ok: false, error: 'restoreDraft 只能是 off / default / light / full' };
  if (!['off', 'on'].includes(next.autoSubmit)) return { ok: false, error: 'autoSubmit 只能是 off / on' };
  if (!['off', 'on'].includes(next.autoSubmitValleyOnly)) return { ok: false, error: 'autoSubmitValleyOnly 只能是 off / on' };
  if (!['off', 'on'].includes(next.noonValley)) return { ok: false, error: 'noonValley 只能是 off / on' };
  if (!['off', 'on'].includes(next.nightValley)) return { ok: false, error: 'nightValley 只能是 off / on' };
  try {
    mkdirSync(dirname(configPath()), { recursive: true });
    writeFileSync(configPath(), JSON.stringify(next, null, 2) + '\n', 'utf8');
  } catch (e) {
    return { ok: false, error: '写配置文件失败：' + (e && e.message ? e.message : e) };
  }
  const cfg = readConfig();
  return { ok: true, config: cfg };
}
