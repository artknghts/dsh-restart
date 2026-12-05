const fs = require('fs');
let s = fs.readFileSync('README.md', 'utf8');

// 1) 配置样例
s = s.replace(
  '  "costPerRoundYuan": 0.5,\n  "balanceYuan": 20,',
  '  "costPerRoundYuan": 0.5,\n  "usageRounds": 5,\n  "priceInputPerM": 0,\n  "priceCacheReadPerM": 0,\n  "priceOutputPerM": 0,\n  "balanceYuan": 20,'
);

// 2) 字段说明
s = s.replace(
  '| `costPerRoundYuan` | 0.5 | 每轮估算值，用于上面那个累计，不是真账单 |',
  '| `costPerRoundYuan` | 0.5 | 每轮估算的**兜底值**（元）。0.9.8 起，能读到会话日志里的真实用量时不用它 |\n'
  + '| `usageRounds` | 5 | 用量取最近几轮取平均（1–50）。**0.9.8 起** |\n'
  + '| `priceInputPerM` | 0 | 输入（缓存未命中）单价，元/百万 token；填 0 = 不折元，退回 `costPerRoundYuan`。**0.9.8 起** |\n'
  + '| `priceCacheReadPerM` | 0 | 缓存命中输入的单价，元/百万 token。**0.9.8 起** |\n'
  + '| `priceOutputPerM` | 0 | 输出单价，元/百万 token。**0.9.8 起** |'
);

// 3) 版本要点（插在 0.9.7 条目前面）
const anchor = '- **0.9.7**：';
const entry = '- **0.9.8**：每轮花费不再拍脑袋——新增 `lib/usage.mjs` 从会话日志（`$DSH_HOME/sessions/**/session.v4.jsonl.zstd`）里读最近 N 轮的真实 token 用量（`inputTokens` / `cacheReadTokens` / `outputTokens`），按你填的单价折成元，`budgetYuan` 的累计改用它；取不到日志或单价填 0 时退回 `costPerRoundYuan`。新增只读接口 `GET /dsh-restart/usage`（结果缓存 30 秒）。顺手修掉一个一直没生效的闸门：`loopGuard(text)` 没拿到 `state`，里面的「仅谷时」「低余额」「总开销」三段全部抛 ReferenceError 被静默吞掉——现在传了 `state`；预算累计的「次数」也从 `log.length`（函数的参数个数，恒为小常数）改成真实的自动提交次数。\n';
if (!s.includes(anchor)) throw new Error('anchor not found');
s = s.replace(anchor, entry + anchor);

fs.writeFileSync('README.md', s);

// 4) package.json 版本
const pj = JSON.parse(fs.readFileSync('package.json', 'utf8'));
pj.version = '0.9.8';
fs.writeFileSync('package.json', JSON.stringify(pj, null, 2) + '\n');
console.log('version', pj.version, 'readme length', s.length);
