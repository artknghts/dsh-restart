// 0.9.8 用量估算测试：只测 lib/usage.mjs 与配置字段，不解 HTTP。
import { readRounds, averageOf, estimateYuan, newestSessionLog, findSessionLog, usageReport } from '../lib/usage.mjs';
import { readConfig, saveConfig, DEFAULTS } from '../lib/config.mjs';
import { readFileSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const results = [];
const ok = (name, cond, extra = '') => { results.push({ name, pass: !!cond, extra }); console.log((cond ? 'PASS' : 'FAIL') + '  ' + name + (extra ? '  ' + extra : '')); };

// 1. 能找到会话日志
const file = newestSessionLog();
ok('找到最近的会话日志', !!file, file);

// 2. 老会话里能聚合出每轮用量
const old = findSessionLog('session-7cc1f883');
const rounds = readRounds(old, 5);
ok('老会话聚合出 5 轮', rounds.length === 5, 'rounds=' + rounds.length);
ok('每轮 token 都是数字', rounds.every((r) => Number.isFinite(r.input) && Number.isFinite(r.output) && r.total > 0));

// 3. 平均
const avg = averageOf(rounds);
ok('平均值不超总和', avg.input <= rounds.reduce((a, r) => a + r.input, 0) && avg.rounds === rounds.length);

// 4. 折算：1M 输入 + 1M 缓存读 + 1M 输出，峰价 2/0.5/8 = 10.5 元（0.10：price 对象是 {input,cacheRead,output}）
const yuan = estimateYuan({ input: 1e6, cacheRead: 1e6, output: 1e6 }, { input: 2, cacheRead: 0.5, output: 8 });
ok('折算 10.5 元', Math.abs(yuan - 10.5) < 1e-9, 'yuan=' + yuan);

// 5. 没填单价 = 不折元
const zero = estimateYuan({ input: 1e6, output: 1e6 }, { input: 0, cacheRead: 0, output: 0 });
ok('没单价折元为 0', zero === 0);

// 6. usageReport 正常返回结构（0.10：auto 模式按官方表，priceSet 由价源决定）
const cfg = { usageRounds: 3, pricingMode: 'auto' };
const rep = usageReport(cfg);
ok('usageReport ok', rep.ok === true, rep.why || '');
ok('usageReport 3 轮', rep.avg && rep.avg.rounds === 3, 'rounds=' + (rep.avg && rep.avg.rounds));
ok('usageReport 给出每轮元数', rep.avgYuan > 0, 'avgYuan=' + rep.avgYuan);
ok('usageReport 标记已填单价', rep.priceSet === true);

// 7. 0.10.7：DeepSeek 模型永远走官方表，手填的 0 价不再把它压成 priceSet=false
const rep0 = usageReport({ usageRounds: 3, pricingMode: 'manual', peakInputPerM: 0, peakCacheReadPerM: 0, peakOutputPerM: 0, offPeakInputPerM: 0, offPeakCacheReadPerM: 0, offPeakOutputPerM: 0 });
ok('手填 0 价不压 DeepSeek 官方价（0.10.7）', rep0.priceSet === true && rep0.avgYuan > 0);
ok('无单价仍给 token', rep0.avg && rep0.avg.total > 0);

// 8. 配置：默认带新字段，能存能读（用临时 DSH_HOME）
const home = join(tmpdir(), 'dsh-usage-test-' + Date.now());
mkdirSync(home, { recursive: true });
process.env.DSH_HOME = home;
ok('DEFAULTS 有 usageRounds=5', DEFAULTS.usageRounds === 5);
ok('DEFAULTS 六个单价是 flash 官方价', DEFAULTS.peakInputPerM === 2 && DEFAULTS.offPeakOutputPerM === 4 && DEFAULTS.pricingMode === 'auto');
const r1 = saveConfig({ peakInputPerM: 1.5, offPeakOutputPerM: 0.8, pricingMode: 'manual', usageRounds: 7 });
ok('保存单价成功', r1.ok === true, r1.error || '');
const cfg2 = readConfig();
ok('读回单价', cfg2.peakInputPerM === 1.5 && cfg2.offPeakOutputPerM === 0.8 && cfg2.pricingMode === 'manual');
ok('读回轮数 7', cfg2.usageRounds === 7);
const r2 = saveConfig({ usageRounds: 999 });
ok('轮数上限夹到 50', readConfig().usageRounds === 50, 'got=' + readConfig().usageRounds);

// 9. 客户端闸门修复的静态检查
const cli = readFileSync(join(process.cwd(), 'lib', 'client.js'), 'utf8');
ok('loopGuard 接收 state', /function loopGuard\(text, state\)/.test(cli));
ok('loopGuard 调用传 state', /loopGuard\(text, state\)/.test(cli));
ok('不再用 log.length 当次数', !/log\.length \* per/.test(cli));
ok('预算闸走会话接口', /loadBudget\(\)/.test(cli) && /dsh-restart\/budget/.test(cli));

try { rmSync(home, { recursive: true, force: true }); } catch {}

const passed = results.filter((r) => r.pass).length;
console.log('\n' + passed + '/' + results.length + ' passed');
if (passed !== results.length) process.exitCode = 1;
