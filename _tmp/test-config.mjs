// 配置读写的回归测试：小数热备时长不被取整、老配置自动迁移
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

// 1) 老配置：没有 coldKeepDays，pendingTtlHours=6（0.8 时代的老语义）
writeFileSync(configPath(), JSON.stringify({ pendingTtlHours: 6, restoreDraft: 'light' }), 'utf8');
let c = readConfig();
ok('老配置的 6 小时热窗被迁到 0.5', c.pendingTtlHours === 0.5, String(c.pendingTtlHours));
ok('冷备默认 7 天', c.coldKeepDays === 7, String(c.coldKeepDays));

// 2) 新配置里写 0.5，读回来还是 0.5（不能被 Math.floor 抹成 0）
writeFileSync(configPath(), JSON.stringify({ pendingTtlHours: 0.5, coldKeepDays: 7 }), 'utf8');
c = readConfig();
ok('0.5 小时原样读回', c.pendingTtlHours === 0.5, String(c.pendingTtlHours));

// 3) saveConfig(0.5) 落盘后仍是 0.5
let r = saveConfig({ pendingTtlHours: 0.5 });
ok('save 0.5 成功', r.ok === true);
const disk = JSON.parse(readFileSync(configPath(), 'utf8'));
ok('落盘的 0.5 没变成 0', disk.pendingTtlHours === 0.5, String(disk.pendingTtlHours));

// 4) 0.75 也保住
r = saveConfig({ pendingTtlHours: 0.75 });
c = readConfig();
ok('0.75 保留两位小数', c.pendingTtlHours === 0.75, String(c.pendingTtlHours));

// 5) 整数天数照旧取整
r = saveConfig({ coldKeepDays: 3.9 });
c = readConfig();
ok('冷备天数向下取整', c.coldKeepDays === 3, String(c.coldKeepDays));

rmSync(base, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
