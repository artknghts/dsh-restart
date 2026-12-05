const fs = require('fs');
const p = 'lib/config.mjs';
let s = fs.readFileSync(p, 'utf8');
const before = s.length;
s = s.replace("  budgetYuan: 0,\n  costPerRoundYuan: 0.5,",
  "  budgetYuan: 0,\n  costPerRoundYuan: 0.5,\n  usageRounds: 5,\n  priceInputPerM: 0,\n  priceCacheReadPerM: 0,\n  priceOutputPerM: 0,");
s = s.replace("for (const k of ['budgetYuan', 'costPerRoundYuan', 'lowBalanceStopYuan']) {",
  "for (const k of ['budgetYuan', 'costPerRoundYuan', 'lowBalanceStopYuan', 'priceInputPerM', 'priceCacheReadPerM', 'priceOutputPerM']) {");
s = s.replace("    budgetYuan: cur.budgetYuan, costPerRoundYuan: cur.costPerRoundYuan,",
  "    budgetYuan: cur.budgetYuan, costPerRoundYuan: cur.costPerRoundYuan,\n    usageRounds: cur.usageRounds, priceInputPerM: cur.priceInputPerM, priceCacheReadPerM: cur.priceCacheReadPerM, priceOutputPerM: cur.priceOutputPerM,");
s = s.replace("for (const k of ['budgetYuan', 'costPerRoundYuan', 'balanceYuan', 'lowBalanceStopYuan']) {",
  "for (const k of ['budgetYuan', 'costPerRoundYuan', 'balanceYuan', 'lowBalanceStopYuan', 'priceInputPerM', 'priceCacheReadPerM', 'priceOutputPerM']) {");
s = s.replace("  if (!['off', 'default', 'light', 'full'].includes(next.restoreDraft))",
  "  const ur = Number(src.usageRounds);\n  if (Number.isFinite(ur) && ur >= 1) next.usageRounds = Math.min(50, Math.max(1, Math.floor(ur)));\n  if (!['off', 'default', 'light', 'full'].includes(next.restoreDraft))");
fs.writeFileSync(p, s);
console.log('length', before, '->', s.length);
