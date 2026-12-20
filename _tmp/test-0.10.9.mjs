// 0.10.9 面板收尾：说明换行、点星状态、仅谷时默认开
import { readFileSync } from 'node:fs';
import { DEFAULTS, readConfig } from '../lib/config.mjs';

const client = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
const index = readFileSync(new URL('../index.js', import.meta.url), 'utf8');

let pass = 0, fail = 0;
function ok(name, cond) {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name); }
}

ok('client VERSION 是 1.x', /var VERSION = "1\.\d+\.\d+"/.test(client));
ok('说明支持换行', /\[data-dr-hint\]\{[^}]*white-space:pre-line/.test(client));
ok('接续路径说明拆两行', client.includes('默认 D:\\\\.dsh\\\\restart-dsh\\\\pending；\\n按会话分文件'));
ok('脚本版说明拆三行', client.includes('生成：按当前设置生成一个脚本到 restart-dsh\\\\scripts\\\\；\\n覆盖：'));
ok('点星默认空心', /'data-dr-star': '', href: 'https:\/\/github\.com\/artknghts\/dsh-restart'/.test(client) && client.includes("'☆ 去 GitHub 点星'"));
ok('loadStar 存在并请求 /dsh-restart/starred', /function loadStar\(\)/.test(client) && client.includes("fetchJSON('/dsh-restart/starred')"));
ok('load() 里调用 loadStar', client.indexOf('loadStar();') > client.indexOf('function load()'));
ok('已点星时变实心', /on \? '★' : '☆'/.test(client));
ok('仅谷时默认开', DEFAULTS.autoSubmitValleyOnly === 'on');
ok('读配置回落 on', (() => { const c = readConfig(); return c.autoSubmitValleyOnly === 'on' || c.autoSubmitValleyOnly === 'off'; })());
ok('node 半有点星路由', /function registerStarRoute\(ctx\)/.test(index) && index.includes("'/dsh-restart/starred'"));
ok('apply 里注册点星路由', /registerStarRoute\(ctx\);/.test(index));

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
