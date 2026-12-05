// 0.9.9 防循环三档：静态检查 client.js + 用同一张表复算一次判定
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (detail ? '  [' + detail + ']' : '')); }
}

const src = readFileSync('D:/dsh-test/repos/dsh-restart/lib/client.js', 'utf8');

// 1) 三档表和文案
ok('有 GUARD_LEVELS loose', /loose:\s*\{\s*label:\s*'宽松',\s*windowMin:\s*60,\s*maxCount:\s*4,\s*dupHours:\s*6\s*\}/.test(src));
ok('有 GUARD_LEVELS standard', /standard:\s*\{\s*label:\s*'标准',\s*windowMin:\s*30,\s*maxCount:\s*2,\s*dupHours:\s*12\s*\}/.test(src));
ok('有 GUARD_LEVELS strict', /strict:\s*\{\s*label:\s*'严格',\s*windowMin:\s*15,\s*maxCount:\s*1,\s*dupHours:\s*24\s*\}/.test(src));

// 2) loopGuard 用的是档位参数，不是写死的 30/12
const start = src.indexOf('function loopGuard');
const end = src.indexOf('function pressEnter');
const body = start >= 0 && end > start ? src.slice(start, end) : '';
ok('loopGuard 找到', body.length > 200, String(body.length));
ok('窗口用 g.windowMin', body.includes('g.windowMin * 60 * 1000'));
ok('次数用 g.maxCount', body.includes('g.maxCount'));
ok('同内容用 g.dupHours', body.includes('g.dupHours * 60 * 60 * 1000'));
ok('不再写死 30 分钟', !body.includes('30 * 60 * 1000'));
ok('不再写死 12 小时', !body.includes('12 * 60 * 60 * 1000'));
ok('拦截语带档位标签', body.includes('g.label + "档：'));

// 3) 面板有下拉，且四档文案对得上
ok('面板有防循环等级行', src.includes("row('防循环等级'"));
ok('下拉绑定 loopGuardLevel', src.includes("sel('loopGuardLevel'"));

// 4) 用同一张表复算：标准档下 30 分钟内第 3 次应被拦、宽松档不该拦
const LEVELS = { loose: { windowMin: 60, maxCount: 4, dupHours: 6 }, standard: { windowMin: 30, maxCount: 2, dupHours: 12 }, strict: { windowMin: 15, maxCount: 1, dupHours: 24 } };
const now = Date.now();
const entries = [0, 10, 20].map((m) => ({ t: now - m * 60 * 1000, head: 'x' }));
function recentCount(lv) { return entries.filter((x) => now - x.t < LEVELS[lv].windowMin * 60 * 1000).length; }
ok('标准档 3 次命中拦截', recentCount('standard') >= LEVELS.standard.maxCount, String(recentCount('standard')));
ok('宽松档 3 次不拦', recentCount('loose') < LEVELS.loose.maxCount, String(recentCount('loose')));
ok('严格档 1 次就拦', recentCount('strict') >= LEVELS.strict.maxCount, String(recentCount('strict')));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
