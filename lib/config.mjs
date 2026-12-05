// 配置：$DSH_HOME/dsh-restart.config.json —— 工具版设置面板与脚本版手改的是同一份文件
import { readFileSync, existsSync } from 'node:fs';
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
    out.configExists = true;
  } catch {}
  return out;
}

export function resolvePendingPath(cfg = readConfig()) {
  if (cfg.pendingPath) return isAbsolute(cfg.pendingPath) ? cfg.pendingPath : join(dshHome(), cfg.pendingPath);
  return join(dshHome(), 'restart-pending.json');
}
