// 0.10.2 面板：档位按钮一次改两个数 / 文本框 / 自动发送门禁 / 谷时二级菜单
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (detail ? '  [' + detail + ']' : '')); }
}

const src = readFileSync('D:/dsh-test/repos/dsh-restart/lib/client.js', 'utf8');

// 1) 五档预设
ok('宽松 12 次 / 6 小时', /loose:\s*\{\s*label:\s*'宽松',\s*maxPerHour:\s*12,\s*dupHours:\s*6\s*\}/.test(src));
ok('标准 6 次 / 12 小时', /standard:\s*\{\s*label:\s*'标准',\s*maxPerHour:\s*6,\s*dupHours:\s*12\s*\}/.test(src));
ok('严格 3 次 / 24 小时', /strict:\s*\{\s*label:\s*'严格',\s*maxPerHour:\s*3,\s*dupHours:\s*24\s*\}/.test(src));
ok('不限制 0 / 0', /none:\s*\{\s*label:\s*'不限制',\s*maxPerHour:\s*0,\s*dupHours:\s*0\s*\}/.test(src));
ok('自定义 -1 / -1', /custom:\s*\{\s*label:\s*'自定义',\s*maxPerHour:\s*-1,\s*dupHours:\s*-1\s*\}/.test(src));

// 2) 按钮同时改两个数（patchMany，且没有连续 patch 覆盖）
const gbStart = src.indexOf('function guardButtons');
const gbEnd = src.indexOf('function sel(');
const gb = gbStart >= 0 && gbEnd > gbStart ? src.slice(gbStart, gbEnd) : '';
ok('guardButtons 找到', gb.length > 200, String(gb.length));
ok('按钮组装一个对象再一次改', gb.includes('patchMany(next)'));
ok('两个值都进 next', gb.includes('next.guardMaxPerHour') && gb.includes('next.guardSameContentHours'));
ok('不再连续三次 patch', !/patch\('guardMaxPerHour',\s*pv\.maxPerHour\);\s*\n\s*if \(pv\.dupHours/.test(gb));
ok('未勾自动发送时按钮置灰', gb.includes('disabled: !!disabled'));

// 3) num() 是文本框，不是 number
const numStart = src.indexOf('function num(k, step)');
const numLine = numStart >= 0 ? src.slice(numStart, numStart + 300) : '';
ok('num 用 text', numLine.includes("type: 'text'"));
ok('num 不带 number 类型', !numLine.includes("type: 'number'"));

// 4) 标签 / 单位 / 占位
ok('标签改为 每小时最多发送', src.includes("row(T('每小时最多发送'"));
ok('标签改为 发送同内容至少间隔', src.includes("row(T('发送同内容至少间隔'"));
ok('次数上限带单位 次', src.includes("T('自动发送次数上限'") && src.includes("T('次'"));
ok('两个框的占位都是 0 = 不限制', (src.match(/placeholder: T\('0 = 不限制'/g) || []).length >= 3);
ok('备注里不再写 0 = 不限制', !src.includes("'自动发送次数上限，0 = 不限制'"));

// 5) 自动发送门禁 + 顺序 + 谷时二级菜单
ok('有 gateOff', src.includes('var gateOff = cfg.autoSubmit !=='));
ok('低余额行在自动发送限额之前', src.indexOf("row(T('低余额停止自动发送'") < src.indexOf("row(T('自动发送限额'"));
ok('谷时不再常驻（进二级菜单）', !src.includes("row('　中午谷时 12:00-14:00', h('input', { type: 'checkbox', checked: cfg.noonValley === 'on', disabled:"));
ok('谷时挂在 data-dr-sub 里', src.includes("(gateOff || cfg.autoSubmitValleyOnly !== 'on') ? null : h('div', { 'data-dr-sub': '' }"));
ok('仅谷时勾选受 gateOff 控制', src.includes("disabled: gateOff, onChange: function (e) { patch('autoSubmitValleyOnly'"));
ok('数字框都受门禁', (src.match(/disabled: gateOff/g) || []).length >= 5);

// 6) loopGuard 仍用两个数值
const lgStart = src.indexOf('function loopGuard');
const lgEnd = src.indexOf('function pressEnter');
const lg = lgStart >= 0 && lgEnd > lgStart ? src.slice(lgStart, lgEnd) : '';
ok('loopGuard 按 60 分钟窗统计', lg.includes('now - x.t < 60 * 60 * 1000'));
ok('次数用 gv.max', lg.includes('gv.max'));
ok('同内容用 gv.dup', lg.includes('gv.dup * 60 * 60 * 1000'));

// 7) 冷备唤醒反馈
ok('有 wakeFail 反馈', src.includes('function wakeFail(el, why)'));
ok('本会话无冷备时给结论', src.includes("wakeFail(el, '本会话没有未删除的冷备')"));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
