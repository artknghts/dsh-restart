// 配置读写的回归测试：热备时长按分钟、老的小时制配置自动迁移、天数仍取整
import { mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const base = join(tmpdir(), 'dsh-restart-cfg-test-' + process.pid);
process.env.DSH_HOME = base;
const { readConfig, saveConfig, restartRoot, configPath } = await import('../lib/config.mjs');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (extra ? ' :: ' + extra : '')); }
}

mkdirSync(restartRoot(), { recursive: true });

// 1) 0.8 老配置：没有 coldKeepDays，pendingTtlHours=6（「过期就不回填」的老语义）
writeFileSync(configPath(), JSON.stringify({ pendingTtlHours: 6, restoreDraft: 'light' }), 'utf8');
let c = readConfig();
ok('老配置 6 小时 → 30 分钟', c.pendingTtlMinutes === 30, String(c.pendingTtlMinutes));
ok('冷备默认 7 天', c.coldKeepDays === 7, String(c.coldKeepDays));

// 2) 0.9.0–0.9.5 配置：小时制 0.5 + coldKeepDays → 迁成 30 分钟
writeFileSync(configPath(), JSON.stringify({ pendingTtlHours: 0.5, coldKeepDays: 7 }), 'utf8');
c = readConfig();
ok('0.5 小时 → 30 分钟', c.pendingTtlMinutes === 30, String(c.pendingTtlMinutes));

// 3) 新配置：直接写分钟，原样读回
writeFileSync(configPath(), JSON.stringify({ pendingTtlMinutes: 30, coldKeepDays: 7 }), 'utf8');
c = readConfig();
ok('30 分钟原样读回', c.pendingTtlMinutes === 30, String(c.pendingTtlMinutes));

// 4) saveConfig(45) 落盘后是 45，且不再写小时制字段
let r = saveConfig({ pendingTtlMinutes: 45 });
ok('save 45 成功', r.ok === true);
const disk = JSON.parse(readFileSync(configPath(), 'utf8'));
ok('落盘 45 分钟', disk.pendingTtlMinutes === 45, String(disk.pendingTtlMinutes));
ok('旧字段 pendingTtlHours 不再落盘', !Object.prototype.hasOwnProperty.call(disk, 'pendingTtlHours'));

// 5) 小数分钟也保住
r = saveConfig({ pendingTtlMinutes: 12.5 });
c = readConfig();
ok('12.5 分钟保留两位小数', c.pendingTtlMinutes === 12.5, String(c.pendingTtlMinutes));

// 6) 整数天数照旧取整
r = saveConfig({ coldKeepDays: 3.9 });
c = readConfig();
ok('冷备天数向下取整', c.coldKeepDays === 3, String(c.coldKeepDays));

// 7) 防循环：默认宽松 12 次/小时、同内容 6 小时
writeFileSync(configPath(), JSON.stringify({ pendingTtlMinutes: 30, coldKeepDays: 7 }), 'utf8');
c = readConfig();
ok('防循环默认标准', c.guardLevel === 'standard' && c.guardMaxPerHour === 6 && c.guardSameContentHours === 12, JSON.stringify([c.guardLevel, c.guardMaxPerHour, c.guardSameContentHours]));

// 8) 旧三档配置自动迁移成次数/小时
writeFileSync(configPath(), JSON.stringify({ pendingTtlMinutes: 30, coldKeepDays: 7, loopGuardLevel: 'strict' }), 'utf8');
c = readConfig();
ok('旧 strict 迁成 3 次/24 小时', c.guardMaxPerHour === 3 && c.guardSameContentHours === 24 && c.guardLevel === 'strict', JSON.stringify([c.guardMaxPerHour, c.guardSameContentHours, c.guardLevel]));

// 9) 每次能改，非法等级归一成 loose
r = saveConfig({ guardLevel: 'custom', guardMaxPerHour: 0, guardSameContentHours: 0 });
c = readConfig();
ok('自定义 0 = 不限制 能存回', r.ok === true && c.guardMaxPerHour === 0 && c.guardSameContentHours === 0 && c.guardLevel === 'custom', JSON.stringify([c.guardMaxPerHour, c.guardSameContentHours, c.guardLevel]));
r = saveConfig({ guardLevel: 'whatever' });
c = readConfig();
ok('非法等级归 standard', r.ok === true && c.guardLevel === 'standard', String(c.guardLevel));

// 10) 低价时段开关与起止时间
r = saveConfig({ pricingMode: 'manual', offPeakEnabled: 'on', offPeakStart: '23:30', offPeakEnd: '07:15' });
c = readConfig();
ok('低价时段可存回', r.ok === true && c.offPeakEnabled === 'on' && c.offPeakStart === '23:30' && c.offPeakEnd === '07:15', JSON.stringify([c.offPeakEnabled, c.offPeakStart, c.offPeakEnd]));

// 11) 自动发送默认勾选（0.10.2）
writeFileSync(configPath(), '{}', 'utf8');
c = readConfig();
ok('自动发送默认 on', c.autoSubmit === 'on', String(c.autoSubmit));

rmSync(base, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
