// 0.10.13：面板语言 auto 判定顺序修正
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const base = join(tmpdir(), 'dsh-restart-0.10.13-' + process.pid);
process.env.DSH_HOME = base;
const { DEFAULTS, readConfig, restartRoot } = await import('../lib/config.mjs');
fs.mkdirSync(restartRoot(), { recursive: true });

const c = fs.readFileSync('lib/client.js', 'utf8');
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const readme = fs.readFileSync('README.md', 'utf8');

let pass = 0, fail = 0;
const ok = (n, cond) => { cond ? (pass++, console.log('  PASS  ' + n)) : (fail++, console.log('  FAIL  ' + n)); };

ok('版本 0.10.13', pkg.version === '0.10.13');
ok('client VERSION 0.10.13', c.includes('var VERSION = "0.10.13"'));

const iNav = c.indexOf('if (/zh/i.test(nav)) return "zh";');
const iHtml = c.indexOf('documentElement.getAttribute("lang")');
ok('先看 navigator.language', iNav > 0 && iHtml > 0 && iNav < iHtml);
ok('默认 uiLang = auto', DEFAULTS.uiLang === 'auto');
ok('readConfig 无配置时 uiLang=auto', readConfig().uiLang === 'auto');
ok('README 有 0.10.13 要点', readme.includes('0.10.13'));
ok('README 面板标题 0.10.13', readme.includes('设置面板（0.10.13）'));

// 本机 live 配置里不应再是 en（是 en 的话中文用户会看到英文面板）
try {
  const live = JSON.parse(fs.readFileSync('D:/.dsh/restart-dsh/config.json', 'utf8'));
  ok('live uiLang 已回 auto', live.uiLang === 'auto');
} catch { ok('live uiLang 已回 auto（无 live 配置，跳过）', true); }


// 0.10.13: 兜底在会话日志失效时改用最新的日志
const idx = fs.readFileSync("index.js", "utf8");
ok("index.js 使用 newestSessionLog", /newestSessionLog/.test(idx));
ok("有日志过旧判断", /statSync\(useLog\)\.mtimeMs < a\.at - 60000/.test(idx));
ok("选中日志回写 a.logPath", /a\.logPath = useLog;/.test(idx));

ok("pending.mjs 导出 pendingRoot", /export function pendingRoot\(/.test(fs.readFileSync("lib/pending.mjs", "utf8")));
ok("打开目录用实际接续目录", /ensureDirs\(\); dir = pendingRoot\(\)/.test(fs.readFileSync("index.js", "utf8")));
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
