// 0.10.0 离线自检：价格解析 / 峰谷折算 / 六个单价配置 / 会话窗口
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dshrestart-0.10-'));
process.env.DSH_HOME = tmp;

const { DEFAULTS, readConfig, saveConfig } = await import('../lib/config.mjs');
const usage = await import('../lib/usage.mjs');
const pricing = await import('../lib/pricing.mjs');
const budget = await import('../lib/budget.mjs');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra === undefined ? '' : JSON.stringify(extra)); }
};

// 1) 官方价表解析（和 zh-cn 文档同款表格）
const md = [
  '| 模型 | 模型 | 模型 | deepseek-flash(1) | deepseek-v4-pro |',
  '| --- | --- | --- | --- | --- |',
  '| 价格(2) | 百万tokens输入 / （缓存命中） | 空闲时段 | 0.02元 | 0.15元 |',
  '| 价格(2) | 百万tokens输入 / （缓存命中） | 高峰时段 | 0.04元 | 0.30元 |',
  '| 价格(2) | 百万tokens输入 / （缓存未命中） | 空闲时段 | 1元 | 4.5元 |',
  '| 价格(2) | 百万tokens输入 / （缓存未命中） | 高峰时段 | 2元 | 9.0元 |',
  '| 价格(2) | 百万tokens输出 | 空闲时段 | 4元 | 13.5元 |',
  '| 价格(2) | 百万tokens输出 | 高峰时段 | 8元 | 27.0元 |',
].join('\n');
const book = pricing.parsePriceDoc(md);
ok('解析出两个模型', Object.keys(book).sort().join(',') === 'deepseek-flash,deepseek-v4-pro', Object.keys(book));
ok('flash 峰时价', book['deepseek-flash'].peak.input === 2 && book['deepseek-flash'].peak.cacheRead === 0.04 && book['deepseek-flash'].peak.output === 8, book['deepseek-flash']);
ok('flash 谷时价', book['deepseek-flash'].off.input === 1 && book['deepseek-flash'].off.output === 4, book['deepseek-flash'].off);
ok('pro 谷时输出', book['deepseek-v4-pro'].off.output === 13.5, book['deepseek-v4-pro'].off);

// 2) 峰谷判断（北京时间）：2026-12-07 周一 10:00 = 峰；12:00 = 谷；周六 = 谷
const bj = (y, m, d, h, mi) => Date.UTC(y, m - 1, d, h - 8, mi || 0);
ok('周一 10:00 峰', usage.isPeak(bj(2026, 12, 7, 10)) === true);
ok('周一 12:30 谷', usage.isPeak(bj(2026, 12, 7, 12, 30)) === false);
ok('周一 15:00 峰', usage.isPeak(bj(2026, 12, 7, 15)) === true);
ok('周六 10:00 谷', usage.isPeak(bj(2026, 12, 5, 10)) === false);

// 3) 一轮折算：flash 峰时 1M 输入未命中 + 1M 缓存命中 + 1M 输出 = 2 + 0.04 + 8 = 10.04
const roundPeak = { input: 1000000, cacheRead: 1000000, output: 1000000, time: bj(2026, 12, 7, 10) };
const roundOff = { ...roundPeak, time: bj(2026, 12, 7, 22) };
const cfgAuto = { ...DEFAULTS, pricingMode: 'auto' };
ok('峰时折算', usage.roundCost(cfgAuto, 'deepseek-flash', roundPeak).yuan === 10.04, usage.roundCost(cfgAuto, 'deepseek-flash', roundPeak));
ok('谷时折算', usage.roundCost(cfgAuto, 'deepseek-flash', roundOff).yuan === 5.02, usage.roundCost(cfgAuto, 'deepseek-flash', roundOff));
ok('旧模型名归一到 flash', usage.normalizeModel('deepseek-chat') === 'deepseek-flash');
ok('未知模型 priceSource=unknown', usage.resolvePrices(cfgAuto, 'gpt-5').source === 'unknown');

// 4) 手动六个单价
const cfgManual = { ...cfgAuto, pricingMode: 'manual', peakInputPerM: 1, peakCacheReadPerM: 0, peakOutputPerM: 2, offPeakInputPerM: 0.5, offPeakCacheReadPerM: 0, offPeakOutputPerM: 1 };
ok('手动峰时价生效', usage.resolvePrices(cfgManual, 'anything').source === 'manual');
ok('手动峰时一轮 = 3 元', usage.roundCost(cfgManual, 'gpt-5', roundPeak).yuan === 3, usage.roundCost(cfgManual, 'gpt-5', roundPeak));
ok('手动谷时一轮 = 1.5 元', usage.roundCost(cfgManual, 'gpt-5', roundOff).yuan === 1.5, usage.roundCost(cfgManual, 'gpt-5', roundOff));

// 5) 配置：默认值 / 存取六个单价 / pricingMode 白名单
const d = readConfig();
ok('默认 pricingMode=auto', d.pricingMode === 'auto');
ok('默认六个单价', d.peakInputPerM === 2 && d.peakCacheReadPerM === 0.04 && d.peakOutputPerM === 8 && d.offPeakInputPerM === 1 && d.offPeakCacheReadPerM === 0.02 && d.offPeakOutputPerM === 4, d);
const saved = saveConfig({ ...d, pricingMode: 'manual', peakInputPerM: 1.25, offPeakOutputPerM: 0.75, coldWakePhrases: '读冷备，继续上次' });
ok('保存成功', saved.ok === true, saved);
const r2 = readConfig();
ok('六个单价写回', r2.pricingMode === 'manual' && r2.peakInputPerM === 1.25 && r2.offPeakOutputPerM === 0.75, r2);
ok('唤醒词写回', r2.coldWakePhrases === '读冷备，继续上次', r2.coldWakePhrases);
const bad = saveConfig({ ...r2, pricingMode: 'whatever' });
ok('非法 pricingMode 归一 auto', bad.ok && readConfig().pricingMode === 'auto', bad);

// 6) 会话窗口：用户说话 → 3 轮；插件回填的那条不算用户输入
const sessDir = path.join(tmp, 'sessions', 'ws', 'session-test01');
fs.mkdirSync(sessDir, { recursive: true });
const t0 = bj(2026, 12, 7, 10);
const recs = [
  { type: 'request/header', time: t0, data: { header: { config: { model: 'deepseek-flash' } } } },
  { type: 'user/message', time: t0 + 1, data: { content: [{ type: 'text', text: '帮我看看这个' }] } },
  { type: 'assistant/message', time: t0 + 2000, data: { turn: 1, usage: { inputTokens: 1000000, cacheReadTokens: 0, outputTokens: 0 } } },
  { type: 'user/message', time: t0 + 3000, data: { content: [{ type: 'text', text: '已重启' }] } },
  { type: 'assistant/message', time: t0 + 4000, data: { turn: 2, usage: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 1000000 } } },
];
const jsonl = recs.map((r) => JSON.stringify(r)).join('\n') + '\n';
fs.writeFileSync(path.join(sessDir, 'session.v4.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(jsonl, 'utf8')));
const rep = budget.budgetReport({ ...readConfig(), budgetYuan: 100 }, 'session-test01', {});
ok('窗口内 2 轮', rep.ok && rep.rounds === 2, rep);
ok('窗口从用户第一条算起', rep.windowStart === t0 + 1, rep.windowStart - t0);
ok('花费 = 2 + 8 = 10 元', rep.spentYuan === 10, rep.spentYuan);
ok('超限判断', budget.budgetReport({ ...readConfig(), budgetYuan: 5 }, 'session-test01', {}).exceeded === true);

// 7) usageReport 认模型 + 价源
const ur = usage.usageReport({ ...readConfig(), usageRounds: 5 }, 'session-test01');
ok('认出模型 flash', ur.ok && ur.model === 'deepseek-flash', ur.model);
ok('价源 official', ur.priceSource === 'official', ur.priceSource);
ok('平均每轮 > 0', ur.avgYuan > 0, ur.avgYuan);

console.log(`\n${pass} passed, ${fail} failed`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
