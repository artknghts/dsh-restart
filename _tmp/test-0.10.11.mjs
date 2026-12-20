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

ok('版本 1.x', /^1\.\d+\.\d+$/.test(pkg.version));
ok('client VERSION 与 package.json 一致', c.includes('var VERSION = "' + pkg.version + '"'));

const iNav = c.indexOf('if (/zh/i.test(nav)) return "zh";');
const iHtml = c.indexOf('documentElement.getAttribute("lang")');
ok('先看 navigator.language', iNav > 0 && iHtml > 0 && iNav < iHtml);
ok('默认 uiLang = auto', DEFAULTS.uiLang === 'auto');
ok('readConfig 无配置时 uiLang=auto', readConfig().uiLang === 'auto');
ok('README 有 0.10.13 要点', readme.includes('0.10.13'));
ok('README 面板标题 1.0.1', readme.includes('设置面板（1.0.1）'));

// 本机 live 配置里不应再是 en（是 en 的话中文用户会看到英文面板）
try {
  const live = JSON.parse(fs.readFileSync('D:/.dsh/restart-dsh/config.json', 'utf8'));
  ok('live uiLang 已回 auto', live.uiLang === 'auto');
} catch { ok('live uiLang 已回 auto（无 live 配置，跳过）', true); }


// 1.1.0: 兜底只读武装会话自己的日志（不再看「最新的日志」，免得串到别的会话）+ 状态机在 lib/ticket.mjs
const idx = fs.readFileSync("index.js", "utf8");
const tk = fs.readFileSync("lib/ticket.mjs", "utf8");
ok("1.1.0: index.js 不再引用 newestSessionLog", !/newestSessionLog/.test(idx));
ok("1.1.0: ticket.mjs 只按 findLog(a.sessionId) 找本会话日志、不用 newestSessionLog", /findLog\(a\.sessionId\)/.test(tk) && !/newestSessionLog/.test(tk));
ok("1.1.0: 兜底核对 finalOutputAfter(file, a.roundAt)", /finalOutputAfter\(file, a\.roundAt\)/.test(tk));
ok("1.1.0: index.js 把三类事件接到 ticket", /ticket\.onTurnStopping\(payload\)/.test(idx) && /ticket\.onStatus\(payload\)/.test(idx) && /ticket\.onDisposed\(\)/.test(idx));
ok("1.1.0: index.js 预注册阶段计时/草稿心跳接口", /registerStageRoute\(ctx\)/.test(idx));

ok("pending.mjs 导出 pendingRoot", /export function pendingRoot\(/.test(fs.readFileSync("lib/pending.mjs", "utf8")));
ok("打开目录用实际接续目录", /ensureDirs\(\); dir = pendingRoot\(\)/.test(fs.readFileSync("index.js", "utf8")));
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
