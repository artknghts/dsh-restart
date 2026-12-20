import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const base = join(tmpdir(), 'dsh-restart-0.10.10-' + process.pid);
process.env.DSH_HOME = base;
const { DEFAULTS, readConfig, saveConfig, restartRoot, configPath } = await import('../lib/config.mjs');
fs.mkdirSync(restartRoot(), { recursive: true });

const c = fs.readFileSync('lib/client.js', 'utf8');
const idx = fs.readFileSync('index.js', 'utf8');
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const readme = fs.readFileSync('README.md', 'utf8');
let pass = 0, fail = 0;
function ok(name, cond) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name); }
}

console.log('== 0.10.10 布局 / 点星 / 双语');

ok('client VERSION 与 package.json 一致', pkg.version === (c.match(/var VERSION = "([^"]+)"/) || [])[1]);
ok('package.json 与 client VERSION 一致', pkg.version === (c.match(/var VERSION = "([^"]+)"/) || [])[1]);

// 布局：标签列收窄、按钮内边距收小、说明列吃满
ok('标签列 128px', /\[data-dr-label\]\{[^}]*flex:0 0 128px/.test(c) && /\[data-dr-label\]\{[^}]*width:128px/.test(c));
ok('说明列 flex:1', /\[data-dr-hint\]\{[^}]*flex:1/.test(c));
ok('按钮内边距 3px 9px', /\[data-dr-btn\]\{[^}]*padding:3px 9px/.test(c));

// 点星：token 查找链 + stargazers 兜底
ok('readGithubToken 存在', /function readGithubToken\(\)/.test(idx));
ok('先看环境变量', /process\.env\.GITHUB_TOKEN \|\| process\.env\.GH_TOKEN/.test(idx));
ok('再看 gh hosts.yml', /hosts\.yml/.test(idx));
ok('再用 git credential fill', /'credential', 'fill'/.test(idx) && /password=/.test(idx));
ok('403 时退回公开 stargazers', /stargazers\?per_page=100/.test(idx) && /403/.test(idx));
ok('能列出登录名判定', /stargazers\?per_page=100/.test(idx) && /login/.test(idx));

// 双语
ok('DEFAULTS.uiLang = auto', DEFAULTS.uiLang === 'auto');
ok('pickLang 存在', /function pickLang\(/.test(c));
ok('auto 读 html lang', /documentElement/.test(c) && /getAttribute\("lang"\)/.test(c));
ok('英文兜底', /navigator\.language/.test(c));
ok('T() 存在并大量使用', /function T\(/.test(c) && (c.match(/T\('/g) || []).length > 60);
ok('语言切换行', /row\(T\('语言/.test(c) && /sel\('uiLang'/.test(c));
ok('三种取值', /\['auto',/.test(c) && /\['zh',/.test(c) && /\['en',/.test(c));
ok('README 有 0.10.10', readme.includes('0.10.10'));

// 配置读写保留 uiLang
const p = configPath();
try { fs.unlinkSync(p); } catch {}
saveConfig({ uiLang: 'en' });
ok('saveConfig 保留 uiLang', JSON.parse(fs.readFileSync(p, 'utf8')).uiLang === 'en');
fs.writeFileSync(p, JSON.stringify({ uiLang: 'xx' }), 'utf8');
ok('非法 uiLang 归 auto', readConfig().uiLang === 'auto');
try { fs.unlinkSync(p); } catch {}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
