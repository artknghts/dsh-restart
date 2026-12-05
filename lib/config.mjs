// 配置：$DSH_HOME/dsh-restart.config.json —— 工具版设置面板与脚本版手改的是同一份文件
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { homedir } from 'node:os';

export const DEFAULTS = {
  preDelaySec: 10,
  relaunchDelaySec: 20,
  gracefulWaitSec: 5,
  restoreDraft: 'off',
  autoSubmit: 'off',
  pendingTtlHours: 6,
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

export function configPath() {
  return join(dshHome(), 'dsh-restart.config.json');
}

export function readConfig() {
  const out = { ...DEFAULTS };
  out.configPath = configPath();
  out.configExists = false;
  const p = configPath();
  if (!existsSync(p)) return out;
  try {
    const raw = JSON.parse(readFileSync(p, 'utf8'));
    for (const k of ['preDelaySec', 'relaunchDelaySec', 'gracefulWaitSec', 'pendingTtlHours']) {
      const v = Number(raw[k]);
      if (Number.isFinite(v) && v >= 0) out[k] = Math.floor(v);
    }
    for (const k of ['restoreDraft', 'autoSubmit', 'exePath', 'pendingPath']) {
      if (typeof raw[k] === 'string' && raw[k].trim() !== '') out[k] = raw[k].trim();
    }
    if (!['off', 'light', 'full'].includes(out.restoreDraft)) out.restoreDraft = 'off';
    if (!['off', 'on'].includes(out.autoSubmit)) out.autoSubmit = 'off';
    for (const k of ['budgetYuan', 'costPerRoundYuan']) {
      const v = Number(raw[k]);
      if (Number.isFinite(v) && v >= 0) out[k] = v;
    }
    out.configExists = true;
  } catch {}
  return out;
}

export function resolvePendingPath(cfg = readConfig()) {
  if (cfg.pendingPath) return isAbsolute(cfg.pendingPath) ? cfg.pendingPath : join(dshHome(), cfg.pendingPath);
  return join(dshHome(), 'restart-pending.json');
}

export function saveConfig(patch) {
  const cur = readConfig();
  const next = {
    preDelaySec: cur.preDelaySec, relaunchDelaySec: cur.relaunchDelaySec, gracefulWaitSec: cur.gracefulWaitSec,
    restoreDraft: cur.restoreDraft, autoSubmit: cur.autoSubmit, pendingTtlHours: cur.pendingTtlHours,
    budgetYuan: cur.budgetYuan, costPerRoundYuan: cur.costPerRoundYuan,
    exePath: cur.exePath, pendingPath: cur.pendingPath,
  };
  const src = patch && typeof patch === 'object' ? patch : {};
  for (const k of ['preDelaySec', 'relaunchDelaySec', 'gracefulWaitSec', 'pendingTtlHours']) {
    const v = Number(src[k]);
    if (Number.isFinite(v) && v >= 0) next[k] = Math.floor(v);
  }
  for (const k of ['budgetYuan', 'costPerRoundYuan']) {
    const v = Number(src[k]);
    if (Number.isFinite(v) && v >= 0) next[k] = Math.round(v * 100) / 100;
  }
  for (const k of ['restoreDraft', 'autoSubmit', 'exePath', 'pendingPath']) {
    if (typeof src[k] === 'string') next[k] = src[k].trim();
  }
  if (!['off', 'light', 'full'].includes(next.restoreDraft)) return { ok: false, error: 'restoreDraft 只能是 off / light / full' };
  if (!['off', 'on'].includes(next.autoSubmit)) return { ok: false, error: 'autoSubmit 只能是 off / on' };
  try {
    writeFileSync(configPath(), JSON.stringify(next, null, 2) + '\n', 'utf8');
  } catch (e) {
    return { ok: false, error: '写配置文件失败：' + (e && e.message ? e.message : e) };
  }
  const cfg = readConfig();
  return { ok: true, config: cfg };
}
