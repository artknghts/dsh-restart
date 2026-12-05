// 0.10.1 防循环：两个输入框（每小时最多 / 同内容间隔小时）+ 五档按钮
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (detail ? '  [' + detail + ']' : '')); }
}

const src = readFileSync('D:/dsh-test/repos/dsh-restart/lib/client.js', 'utf8');

// 1) 五档预设的数值
ok('宽松 12 次 / 6 小时', /loose:\s*\{\s*label:\s*'宽松',\s*maxPerHour:\s*12,\s*dupHours:\s*6\s*\}/.test(src));
ok('标准 6 次 / 12 小时', /standard:\s*\{\s*label:\s*'标准',\s*maxPerHour:\s*6,\s*dupHours:\s*12\s*\}/.test(src));
ok('严格 3 次 / 24 小时', /strict:\s*\{\s*label:\s*'严格',\s*maxPerHour:\s*3,\s*dupHours:\s*24\s*\}/.test(src));
ok('不限制 0 / 0', /none:\s*\{\s*label:\s*'不限制',\s*maxPerHour:\s*0,\s*dupHours:\s*0\s*\}/.test(src));
ok('自定义 -1 / -1', /custom:\s*\{\s*label:\s*'自定义',\s*maxPerHour:\s*-1,\s*dupHours:\s*-1\s*\}/.test(src));

// 2) loopGuard 用 guardValues 的两个数，不再有时长窗/档位标签
const start = src.indexOf('function loopGuard');
const end = src.indexOf('function pressEnter');
const body = start >= 0 && end > start ? src.slice(start, end) : '';
ok('loopGuard 找到', body.length > 200, String(body.length));
ok('读 guardValues', body.includes('guardValues(state)'));
ok('按 60 分钟窗统计', body.includes('now - x.t < 60 * 60 * 1000'));
ok('次数用 gv.max', body.includes('gv.max'));
ok('同内容用 gv.dup', body.includes('gv.dup * 60 * 60 * 1000'));
ok('0 = 不限制（两个 0 都判了）', body.includes('if (gv.max > 0)') && body.includes('if (gv.dup > 0)'));
ok('不再有 windowMin', !body.includes('windowMin'));

// 3) 面板：两个输入框 + 五个按钮 + 自动发送限额
ok('有每小时最多行', src.includes("row('每小时最多'"));
ok('有同内容至少间隔行', src.includes("row('同内容至少间隔'"));
ok('有档位按钮组', src.includes('guardButtons(cfg)'));
ok('五个预设按钮都渲染', src.includes('Object.keys(GUARD_PRESETS)'));
ok('自动发送限额行', src.includes("row('自动发送限额'"));
ok('限额输入框带 0 = 不限占位', src.includes("placeholder: '0 = 不限'"));
ok('旧的总开销上限行没了', !src.includes("row('总开销上限'"));
ok('旧的防循环等级下拉没了', !src.includes("sel('loopGuardLevel'"));

// 4) 冷备唤醒没读到要回写反馈
ok('有 wakeFail 反馈', src.includes('function wakeFail(el, why)'));
ok('没命中本会话冷备时给结论', src.includes("wakeFail(el, '本会话没有未删除的冷备')"));
ok('冷备为空时给结论', src.includes("wakeFail(el, '没有找到本会话未删除的冷备')"));

// 5) 低价时段二级菜单
ok('有低价时段开关', src.includes("row('　低价时段'"));
ok('低价时段关了不渲染谷时框', src.includes("cfg.offPeakEnabled === 'on' ? h('div', { 'data-dr-sub2': '' }"));

// 6) 备注文案
ok('冷备唤醒备注照用户原话', src.includes('输入后读取当前会话未删冷备；多个用逗号隔开'));
ok('回填强度备注改成热备', src.includes('不回填也会读取热备接续文件'));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
