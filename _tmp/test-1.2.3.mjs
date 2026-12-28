// 1.2.3：9.1 判定无需接续时不写占位记录（不回填不自动执行）；9.2 工作票第 4 项 autoExecute
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';

const root = path.resolve(import.meta.dirname, '..');
const clientSrc = fs.readFileSync(path.join(root, 'lib/client.js'), 'utf8');
const idxSrc = fs.readFileSync(path.join(root, 'index.js'), 'utf8');
const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const plugin = JSON.parse(fs.readFileSync(path.join(root, 'dsh.plugin.json'), 'utf8'));

let pass = 0, fail = 0;
function ok(name, cond) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name); }
}

console.log('== 1.2.3 静态检查 ==');
const cliVer = (clientSrc.match(/var VERSION = "([^"]+)"/) || [])[1];
ok('版本一致：package / plugin / client', /^1\.2\.\d+$/.test(pkg.version) && pkg.version === plugin.version && pkg.version === cliVer);
ok('package 已是 1.2.3', pkg.version === '1.2.3');
ok('README 记了 1.2.3 与 autoExecute', /\*\*1\.2\.3\*\*/.test(readme) && /autoExecute/.test(readme));
ok('index.js 不再写「本次重启：判定无需接续」占位记录', !idxSrc.includes('本次重启：判定无需接续。上一轮的上下文请查阅对话记录。') && !/const finalPending = needContinuation/.test(idxSrc) && !/writePending\(\{ pending: finalPending/.test(idxSrc));
ok('index.js 留空 pending 时不调用 writePending（在 needContinuation 分支里）', /if \(needContinuation\) \{[\s\S]*?writePending\(\{ pending: pendingText, reason, cwd, sessionId: ctxInfo\.sessionId, autoExecute \}\)/.test(idxSrc) && /const autoExecute = args\.autoExecute !== false;/.test(idxSrc));
ok('index.js 快照带 pendingAutoExecute', /pendingAutoExecute: rec \? rec\.autoExecute !== false : true/.test(idxSrc));
ok('index.js 工具有 autoExecute 参数', /autoExecute: \{ type: 'boolean'/.test(idxSrc));
ok('client.js 按 pendingAutoExecute 把关', /state\.autoSubmit === 'on' && state\.pendingAutoExecute !== false/.test(clientSrc) && /DSHRESTART_SUBMIT_SKIP 工作票本次不自动执行/.test(clientSrc));

console.log('== pending.mjs：writePending 存 autoExecute，旧记录缺字段按 true ==');
{
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-restart-123-'));
  process.env.DSH_HOME = tmpHome;
  const mod = await import('../lib/pending.mjs?' + Date.now());
  const r1 = mod.writePending({ pending: 'A 的接续', reason: 'r', cwd: tmpHome, sessionId: 'session-A', autoExecute: false });
  ok('writePending(autoExecute:false) 落盘为 false', r1.autoExecute === false);
  const onDisk = JSON.parse(fs.readFileSync(r1.path, 'utf8'));
  ok('盘上 JSON autoExecute=false', onDisk.autoExecute === false);
  const back = mod.readPending({ sessionId: 'session-A' });
  ok('readPending 读回 autoExecute=false', back && back.autoExecute === false);
  const desc = mod.describe(back);
  ok('describe 写明不自动执行', /不自动执行/.test(desc) && /只回填/.test(desc));
  const r2 = mod.writePending({ pending: 'B 的接续', reason: 'r', cwd: tmpHome, sessionId: 'session-B' });
  ok('不传 autoExecute 默认 true', r2.autoExecute === true);
  // 旧记录（没有 autoExecute 字段）→ 按 true
  const oldFile = path.join(mod.hotDir(), 'legacy-rec.json');
  fs.writeFileSync(oldFile, JSON.stringify({ version: 2, createdAt: new Date().toISOString(), reason: '', pending: '旧记录', cwd: tmpHome, sessionId: 'session-old', heat: 'hot' }), 'utf8');
  const oldRec = mod.readPending({ sessionId: 'session-old' });
  ok('旧记录 autoExecute === undefined（快照按 true）', oldRec && oldRec.autoExecute === undefined);
  // 9.1：清掉本会话热备后，readPending 按 sessionId 读不到本会话记录
  const removed = mod.clearPending({ sessionId: 'session-A' });
  ok('clearPending(sessionId) 清掉 A 的热备', removed.length === 1 && removed[0].sessionId === 'session-A');
  ok('A 清掉后按 sessionId 不再命中 A（会回退到别的会话/最新）', mod.readPending({ sessionId: 'session-A' }).sessionId !== 'session-A');
  fs.rmSync(tmpHome, { recursive: true, force: true });
}

// 客户端行为：用假 DOM / 假定时器 / 假 fetch 跑 lib/client.js 的 run()
function makeEnv(stateExtra, lightObj) {
  const ls = new Map();
  ls.set('dsh.sessions.current', JSON.stringify({ sessionId: 'session-A' }));
  const marks = [], posts = [], calls = [];
  let now = 0, timerSeq = 0;
  const timers = new Map();
  const baseNow = Date.parse('2026-12-28T13:00:00Z');
  const realDate = Date;
  function FakeDate(...a) { return a.length ? new realDate(...a) : new realDate(baseNow + now); }
  FakeDate.now = () => baseNow + now;
  const composerEl = {
    isContentEditable: true, innerText: '',
    getBoundingClientRect: () => ({ width: 600, height: 80, top: 500, left: 100, right: 700, bottom: 580 }),
    focus() {},
    dispatchEvent(ev) {
      if (ev && ev.type === 'keydown' && ev.key === 'Enter') { if (composerEl.innerText.trim()) composerEl.innerText = ''; return true; }
      return true;
    },
    querySelectorAll: () => [],
    closest: () => null,
  };
  const state = Object.assign({
    pluginVersion: '1.2.3', restoreDraft: 'light', autoSubmit: 'on', restoreDefaultText: '已重启',
    hasPending: true, pendingId: 'rec-1', pending: '这是一段接续文本', pendingSessionId: 'session-A',
    pendingAutoExecute: true, restartArmed: false, guardMaxPerHour: 0, guardSameContentHours: 0, budgetYuan: 0, balanceYuan: 0, lowBalanceStopYuan: 0,
  }, stateExtra || {});
  const sandbox = {
    console: { log() {}, error() {} },
    Date: FakeDate,
    window: {
      localStorage: {
        getItem(k) { return ls.has(k) ? ls.get(k) : null; },
        setItem(k, v) { ls.set(k, String(v)); if (k === 'dsh-restart:restore') marks.push(String(v)); },
        removeItem(k) { ls.delete(k); },
      },
      addEventListener() {},
      __ModuleLoader__: { load(o) { sandbox.__factory = o.factory; } },
      getSelection: () => ({ removeAllRanges() {}, addRange() {} }),
    },
    document: {
      querySelectorAll: (sel) => (sel === '[contenteditable="true"]' ? [composerEl] : []),
      querySelector: () => null,
      createRange: () => ({ selectNodeContents() {}, collapse() {} }),
      execCommand(cmd, ui, text) { if (cmd === 'insertText') { composerEl.innerText += text; return true; } return false; },
      createElement: () => ({ setAttribute() {}, textContent: '', appendChild() {} }),
      head: { appendChild() {} },
    },
    fetch(url, opt) {
      calls.push((opt && opt.method ? opt.method + ' ' : 'GET ') + url);
      function okRes(o) { const j = o.json; o.text = async () => JSON.stringify(await j()); return Promise.resolve(Object.assign({ ok: true, status: 200 }, o)); }
      if (url === '/dsh-restart/pending' && (!opt || !opt.method)) return okRes({ ok: true, json: async () => state });
      if (opt && opt.method === 'POST') { let body = {}; try { body = JSON.parse(opt.body); } catch {} posts.push({ url, body }); return okRes({ ok: true, json: async () => ({ ok: true }) }); }
      if (url === '/dsh-restart/light') return okRes({ ok: true, json: async () => lightObj });
      if (url === '/dsh-restart/usage') return okRes({ ok: true, json: async () => ({ ok: true, avg: null }) });
      if (url === '/dsh-restart/budget') return okRes({ ok: true, json: async () => ({ ok: true, spentYuan: 0, rounds: 0 }) });
      return okRes({ ok: true, json: async () => ({ ok: true, config: {}, version: '1.2.3' }) });
    },
    setTimeout(fn, ms) { const id = ++timerSeq; timers.set(id, { fn, at: now + (ms || 0) }); return id; },
    clearTimeout(id) { timers.delete(id); },
    setInterval() { return 0; }, clearInterval() {},
    Promise, JSON, Object, Array, String, Number, Math, Error, RegExp, Map, Set,
    KeyboardEvent: function KeyboardEvent(type, opt) { return Object.assign({ type: type }, opt || {}); },
  };
  sandbox.globalThis = sandbox;
  sandbox.window.document = sandbox.document;
  async function flushMicro(n = 80) { for (let i = 0; i < n; i++) await Promise.resolve(); }
  async function advance(ms) {
    const target = now + ms;
    for (let guard = 0; guard < 400; guard++) {
      await flushMicro();
      let next = null;
      for (const [id, t] of timers) if (t.at <= target && (!next || t.at < next.t.at)) next = { id, t };
      if (!next) break;
      timers.delete(next.id); now = next.t.at; next.t.fn();
    }
    now = target; await flushMicro();
  }
  function load() {
    vm.runInNewContext(clientSrc, sandbox, { filename: 'client.js' });
    return sandbox.__factory(function () { throw new Error('no react'); });
  }
  return { load, advance, composerEl, marks, posts, calls, ls, state };
}
function applyExp(env, exp) {
  exp.apply({ get(name) { return name === 'uiWorkspace' ? { openSession() {} } : null; } });
}

console.log('== 场景 9.2-a：autoExecute=false + 全局自动发送开 ==');
{
  const light = { ok: true, ready: true, exists: true, light: 'green', checking: false, ageMs: 500 };
  const env = makeEnv({ pendingAutoExecute: false }, light);
  applyExp(env, env.load());
  await env.advance(10000);
  ok('回填成功', env.marks.some(m => /DSHRESTART_RESTORE_OK/.test(m)));
  ok('没有自动发送（无 SUBMIT_OK / autoSubmitted）', !env.marks.some(m => /DSHRESTART_SUBMIT_OK/.test(m)) && !env.posts.some(p => p.body && p.body.stage === 'autoSubmitted'));
  ok('没有去看红绿灯、也不自动按回车', !env.marks.some(m => /DSHRESTART_LIGHT_READY/.test(m)) && env.marks.some(m => /DSHRESTART_SUBMIT_SKIP 工作票本次不自动执行/.test(m)));
  ok('文字还在输入框里', env.composerEl.innerText.includes('这是一段接续文本'));
  ok('接续记录照常被消费', env.posts.some(p => p.url === '/dsh-restart/pending' && p.body && p.body.consume === true));
}

console.log('== 场景 9.2-b：autoExecute 缺省（老记录）→ 跟随全局自动发送 ==');
{
  const light = { ok: true, ready: true, exists: true, light: 'green', checking: false, ageMs: 500 };
  const env = makeEnv({ pendingAutoExecute: undefined }, light);
  applyExp(env, env.load());
  await env.advance(10000);
  ok('自动发送成功', env.marks.some(m => /DSHRESTART_SUBMIT_OK/.test(m)) || env.posts.some(p => p.body && p.body.stage === 'autoSubmitted'));
}

console.log('== 场景 9.2-c：autoExecute=true 但全局关闭 → 不自动发送 ==');
{
  const light = { ok: true, ready: true, exists: true, light: 'green', checking: false, ageMs: 500 };
  const env = makeEnv({ pendingAutoExecute: true, autoSubmit: 'off' }, light);
  applyExp(env, env.load());
  await env.advance(10000);
  ok('回填成功但不自动发送', env.marks.some(m => /DSHRESTART_RESTORE_OK/.test(m)) && !env.marks.some(m => /DSHRESTART_SUBMIT_OK/.test(m)));
  ok('文字还在输入框里', env.composerEl.innerText.includes('这是一段接续文本'));
}

console.log('== 场景 9.1：pending 留空 → 快照无记录，no-pending 跳过 ==');
{
  const light = { ok: true, ready: true, exists: true, light: 'green', checking: false, ageMs: 500 };
  const env = makeEnv({ hasPending: false, pendingId: null, pending: '', pendingSessionId: '', pendingAutoExecute: true }, light);
  applyExp(env, env.load());
  await env.advance(10000);
  ok('RESTORE_SKIP no-pending', env.marks.some(m => /DSHRESTART_RESTORE_SKIP no-pending/.test(m)));
  ok('没有回填、没有任何自动发送', !env.marks.some(m => /DSHRESTART_RESTORE_OK|DSHRESTART_SUBMIT_OK/.test(m)) && env.composerEl.innerText === '');
  ok('没有消费（本来就没记录）', !env.posts.some(p => p.body && p.body.consume === true));
}

console.log(`\n通过 ${pass}，失败 ${fail}`);
process.exit(fail ? 1 : 0);
