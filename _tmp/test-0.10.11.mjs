// 0.10.11：面板语言 auto 判定顺序修正
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const base = join(tmpdir(), 'dsh-restart-0.10.11-' + process.pid);
process.env.DSH_HOME = base;
const { DEFAULTS, readConfig, restartRoot } = await import('../lib/config.mjs');
fs.mkdirSync(restartRoot(), { recursive: true });

const c = fs.readFileSync('lib/client.js', 'utf8');
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const readme = fs.readFileSync('README.md', 'utf8');

let pass = 0, fail = 0;
const ok = (n, cond) => { cond ? (pass++, console.log('  PASS  ' + n)) : (fail++, console.log('  FAIL  ' + n)); };

ok('版本 0.10.11', pkg.version === '0.10.11');
ok('client VERSION 0.10.11', c.includes('var VERSION = "0.10.11"'));

const iNav = c.indexOf('if (/zh/i.test(nav)) return "zh";');
const iHtml = c.indexOf('documentElement.getAttribute("lang")');
ok('先看 navigator.language', iNav > 0 && iHtml > 0 && iNav < iHtml);
ok('默认 uiLang = auto', DEFAULTS.uiLang === 'auto');
ok('readConfig 无配置时 uiLang=auto', readConfig().uiLang === 'auto');
ok('README 有 0.10.11 要点', readme.includes('0.10.11'));
ok('README 面板标题 0.10.11', readme.includes('设置面板（0.10.11）'));

// 本机 live 配置里不应再是 en（是 en 的话中文用户会看到英文面板）
try {
  const live = JSON.parse(fs.readFileSync('D:/.dsh/restart-dsh/config.json', 'utf8'));
  ok('live uiLang 已回 auto', live.uiLang === 'auto');
} catch { ok('live uiLang 已回 auto（无 live 配置，跳过）', true); }

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
