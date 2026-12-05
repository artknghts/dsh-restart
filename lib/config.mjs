// 配置：$DSH_HOME/restart-dsh/config.json —— 工具版设置面板与脚本版手改的是同一份文件
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, isAbsolute, dirname } from 'node:path';
import { homedir } from 'node:os';

export const DEFAULTS = {
  preDelaySec: 10,
  relaunchDelaySec: 20,
  gracefulWaitSec: 5,
  restoreDraft: 'light',
  autoSubmit: 'on',
  autoSubmitValleyOnly: 'on',
  noonValley: 'on',
  nightValley: 'on',
  restoreDefaultText: '已重启',
  lowBalanceStopYuan: 0,
  guardLevel: 'standard',
  guardMaxPerHour: 6,
  guardSameContentHours: 12,
  pendingTtlMinutes: 30,
  coldKeepDays: 7,
  exePath: 'D:\\deepseek H\\DeepSeek Harness.exe',
  pendingPath: '',
  budgetYuan: 0,
  costPerRoundYuan: 0.5,
  usageRounds: 5,
  // 0.10.4：用量估算口径。last5 = 取最近 N 轮；average = 全部已记录轮；last1 = 只用上一轮
  usageMode: 'last5',
  safetyFactor: 1.5,
  // 0.10.0：价格按官方表（元 / 百万 token）分峰谷。auto = 按当前模型查内置表；manual = 用户自己填（非 DeepSeek 模型）。
  pricingMode: 'auto',
  coldWakePhrases: '读取接续文件',
  // 0.10.10：面板语言 auto/zh/en；auto 跟随 DSH 界面语言（宿主给 <html lang>），否则看浏览器语言。
  uiLang: 'auto',
  peakInputPerM: 2,
  peakCacheReadPerM: 0.04,
  peakOutputPerM: 8,
  offPeakInputPerM: 1,
  offPeakCacheReadPerM: 0.02,
  offPeakOutputPerM: 4,
  offPeakEnabled: 'off',
  offPeakStart: '22:00',
  offPeakEnd: '08:00',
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
    // 热备时长单位是分钟（0.9.6 起）。0.9.0–0.9.5 存的是小时制 pendingTtlHours，读到就乘 60 迁过来。
    let ttlMin = Number(raw.pendingTtlMinutes);
    if (!Number.isFinite(ttlMin) || ttlMin < 0) {
      const ttlHour = Number(raw.pendingTtlHours);
      ttlMin = Number.isFinite(ttlHour) && ttlHour >= 0 ? ttlHour * 60 : NaN;
    }
    if (Number.isFinite(ttlMin) && ttlMin >= 0) out.pendingTtlMinutes = Math.round(ttlMin * 100) / 100;
    // 0.9.0 之前没有 coldKeepDays 字段，那种老配置里的 pendingTtlHours=6 是「过期就不回填」的老语义，
    // 直接套到热备上会变成 6 小时热窗。没有 coldKeepDays 就说明是老配置，统一回到默认 30 分钟。
    if (!Object.prototype.hasOwnProperty.call(raw, 'coldKeepDays') && out.pendingTtlMinutes >= 360) {
      out.pendingTtlMinutes = DEFAULTS.pendingTtlMinutes;
    }
    for (const k of ['restoreDraft', 'autoSubmit', 'autoSubmitValleyOnly', 'noonValley', 'nightValley', 'restoreDefaultText', 'exePath', 'pendingPath', 'guardLevel', 'pricingMode', 'coldWakePhrases', 'offPeakEnabled', 'offPeakStart', 'offPeakEnd', 'usageMode', 'uiLang']) {
      if (typeof raw[k] === 'string' && raw[k].trim() !== '') out[k] = raw[k].trim();
    }
    if (!['auto', 'manual'].includes(out.pricingMode)) out.pricingMode = 'auto';
  if (!['auto', 'zh', 'en'].includes(out.uiLang)) out.uiLang = 'auto';
    // 0.10.1：旧的 loopGuardLevel（三档时间窗）迁成「次数/小时 + 同内容小时」。
    const legacyGuard = { loose: [12, 6], standard: [6, 12], strict: [3, 24] }[raw.loopGuardLevel];
    if (legacyGuard && !Number.isFinite(Number(raw.guardMaxPerHour))) {
      out.guardMaxPerHour = legacyGuard[0];
      out.guardSameContentHours = legacyGuard[1];
      out.guardLevel = ['loose', 'standard', 'strict'].includes(raw.loopGuardLevel) ? raw.loopGuardLevel : 'custom';
    }
    if (!['loose', 'standard', 'strict', 'none', 'custom'].includes(out.guardLevel)) out.guardLevel = 'standard';
    if (!['off', 'on'].includes(out.offPeakEnabled)) out.offPeakEnabled = 'off';
    if (!['last5', 'average', 'last1'].includes(out.usageMode)) out.usageMode = 'last5';
    for (const k of ['guardMaxPerHour', 'guardSameContentHours']) {
      const v = Number(raw[k]);
      if (Number.isFinite(v) && v >= 0) out[k] = Math.floor(v);
    }
    if (!['off', 'default', 'light', 'full'].includes(out.restoreDraft)) out.restoreDraft = 'off';
    if (!['off', 'on'].includes(out.autoSubmit)) out.autoSubmit = 'on';
    if (!['off', 'on'].includes(out.autoSubmitValleyOnly)) out.autoSubmitValleyOnly = 'on';
    if (!['off', 'on'].includes(out.noonValley)) out.noonValley = 'on';
    if (!['off', 'on'].includes(out.nightValley)) out.nightValley = 'on';
    for (const k of ['budgetYuan', 'costPerRoundYuan', 'lowBalanceStopYuan', 'peakInputPerM', 'peakCacheReadPerM', 'peakOutputPerM', 'offPeakInputPerM', 'offPeakCacheReadPerM', 'offPeakOutputPerM', 'safetyFactor']) {
      const v = Number(raw[k]);
      if (Number.isFinite(v) && v >= 0) out[k] = v;
    }
    // 0.9.8：用量取最近几轮（1–50）
    const ur = Number(raw.usageRounds);
    if (Number.isFinite(ur) && ur >= 1) out.usageRounds = Math.min(50, Math.max(1, Math.floor(ur)));
    const sf = Number(raw.safetyFactor);
    if (Number.isFinite(sf) && sf > 0) out.safetyFactor = Math.round(sf * 100) / 100;
    if (![1.5, 2].includes(out.safetyFactor)) out.safetyFactor = 1.5;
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
    restoreDefaultText: cur.restoreDefaultText, pendingTtlMinutes: cur.pendingTtlMinutes, coldKeepDays: cur.coldKeepDays,
lowBalanceStopYuan: cur.lowBalanceStopYuan, guardLevel: cur.guardLevel, guardMaxPerHour: cur.guardMaxPerHour, guardSameContentHours: cur.guardSameContentHours,
    budgetYuan: cur.budgetYuan, costPerRoundYuan: cur.costPerRoundYuan,
    usageRounds: cur.usageRounds, usageMode: cur.usageMode, safetyFactor: cur.safetyFactor,
    pricingMode: cur.pricingMode, coldWakePhrases: cur.coldWakePhrases, uiLang: cur.uiLang,
    peakInputPerM: cur.peakInputPerM, peakCacheReadPerM: cur.peakCacheReadPerM, peakOutputPerM: cur.peakOutputPerM,
    offPeakInputPerM: cur.offPeakInputPerM, offPeakCacheReadPerM: cur.offPeakCacheReadPerM, offPeakOutputPerM: cur.offPeakOutputPerM,
    offPeakEnabled: cur.offPeakEnabled, offPeakStart: cur.offPeakStart, offPeakEnd: cur.offPeakEnd,
    exePath: cur.exePath, pendingPath: cur.pendingPath,
  };
  const src = patch && typeof patch === 'object' ? patch : {};
  for (const k of ['preDelaySec', 'relaunchDelaySec', 'gracefulWaitSec', 'coldKeepDays']) {
    const v = Number(src[k]);
    if (Number.isFinite(v) && v >= 0) next[k] = Math.floor(v);
  }
  // 热备时长按分钟存，允许小数；旧的 pendingTtlHours（小时）也接受，方便老前端/老脚本过渡
  let srcTtl = Number(src.pendingTtlMinutes);
  if (!Number.isFinite(srcTtl) || srcTtl < 0) {
    const srcHour = Number(src.pendingTtlHours);
    srcTtl = Number.isFinite(srcHour) && srcHour >= 0 ? srcHour * 60 : NaN;
  }
  if (Number.isFinite(srcTtl) && srcTtl >= 0) next.pendingTtlMinutes = Math.round(srcTtl * 100) / 100;
  for (const k of ['budgetYuan', 'costPerRoundYuan', 'balanceYuan', 'lowBalanceStopYuan', 'peakInputPerM', 'peakCacheReadPerM', 'peakOutputPerM', 'offPeakInputPerM', 'offPeakCacheReadPerM', 'offPeakOutputPerM', 'safetyFactor']) {
    const v = Number(src[k]);
    if (Number.isFinite(v) && v >= 0) next[k] = Math.round(v * 100) / 100;
  }
  for (const k of ['restoreDraft', 'autoSubmit', 'autoSubmitValleyOnly', 'noonValley', 'nightValley', 'restoreDefaultText', 'exePath', 'pendingPath', 'guardLevel', 'pricingMode', 'coldWakePhrases', 'offPeakEnabled', 'offPeakStart', 'offPeakEnd', 'usageMode', 'uiLang']) {
    if (typeof src[k] === 'string') next[k] = src[k].trim();
  }
  if (!['auto', 'manual'].includes(next.pricingMode)) next.pricingMode = 'auto';
    if (!['auto', 'zh', 'en'].includes(next.uiLang)) next.uiLang = 'auto';
  for (const k of ['guardMaxPerHour', 'guardSameContentHours']) {
    const v = Number(src[k]);
    if (Number.isFinite(v) && v >= 0) next[k] = Math.floor(v);
  }
  const ur = Number(src.usageRounds);
  if (Number.isFinite(ur) && ur >= 1) next.usageRounds = Math.min(50, Math.max(1, Math.floor(ur)));
  if (!['last5', 'average', 'last1'].includes(next.usageMode)) next.usageMode = 'last5';
  if (![1.5, 2].includes(next.safetyFactor)) next.safetyFactor = 1.5;
  if (!['loose', 'standard', 'strict', 'none', 'custom'].includes(next.guardLevel)) next.guardLevel = 'standard';
  if (!['off', 'on'].includes(next.offPeakEnabled)) return { ok: false, error: 'offPeakEnabled 只能是 off / on' };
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
