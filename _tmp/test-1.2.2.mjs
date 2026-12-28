// 1.2.2：没装 dsh-bili-light（exists=false）→ 不等红绿灯，直接自动发送；装了但没绿 → 继续等
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve(import.meta.dirname, '..');
const clientSrc = fs.readFileSync(path.join(root, 'lib/client.js'), 'utf8');
const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const plugin = JSON.parse(fs.readFileSync(path.join(root, 'dsh.plugin.json'), 'utf8'));

let pass = 0, fail = 0;
function ok(name, cond) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name); }
}

console.log('== 1.2.2 静态检查 ==');
ok('版本一致：package / plugin / client（1.2.x 随版本走）', /^1\.2\.\d+$/.test(pkg.version) && plugin.version === pkg.version && clientSrc.includes('var VERSION = "' + pkg.version + '";'));
ok('README 记了 1.2.2 与 exists=false', /\*\*1\.2\.2\*\*/.test(readme) && /exists=false/.test(readme) && /没装 `dsh-bili-light`/.test(readme));
ok('客户端有 exists === false 分支', clientSrc.includes('d.exists === false') && clientSrc.includes('DSHRESTART_LIGHT_SKIP'));
ok('light.mjs judgeLight(null) 仍返回 exists=false、ready=false', (await import('../lib/light.mjs')).judgeLight(null, 1).exists === false && (await import('../lib/light.mjs')).judgeLight(null, 1).ready === false);

function makeEnv(lightObj, extra) {
  extra = extra || {};
  const ls = new Map();
  ls.set('dsh.sessions.current', JSON.stringify({ sessionId: 'session-A' }));
  const marks = [], posts = [], calls = [];
  let now = 0, timerSeq = 0;
  const timers = new Map();
  const baseNow = Date.parse('2026-12-26T13:00:00Z');
  const realDate = Date;
  function FakeDate(...a) { return a.length ? new realDate(...a) : new realDate(baseNow + now); }
  FakeDate.now = () => baseNow + now;

  const composerEl = {
    isContentEditable: true, innerText: '',
    getBoundingClientRect: () => ({ width: 600, height: 80, top: 500, left: 100, right: 700, bottom: 580 }),
    focus() {},
    dispatchEvent(ev) {
      if (ev && ev.type === 'keydown' && ev.key === 'Enter') {
        // 真实界面里按回车会把内容发出去（输入框清空）
        if (composerEl.innerText.trim()) { composerEl.innerText = ''; }
        return true;
      }
      return true;
    },
    querySelectorAll: () => [],
    closest: () => null,
  };

  const state = Object.assign({
    pluginVersion: '1.2.2', restoreDraft: 'light', autoSubmit: 'on', restoreDefaultText: '已重启',
    hasPending: true, pendingId: 'rec-1', pending: '这是一段接续文本', pendingSessionId: 'session-A',
    restartArmed: false, guardMaxPerHour: 0, guardSameContentHours: 0, budgetYuan: 0, balanceYuan: 0, lowBalanceStopYuan: 0,
  }, extra.state || {});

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
      if (url === '/dsh-restart/pending' && (!opt || !opt.method)) return okRes({ ok: true, json: async () => state });
      if (opt && opt.method === 'POST') { let body = {}; try { body = JSON.parse(opt.body); } catch {} posts.push({ url, body }); return okRes({ ok: true, text: async () => '{"ok":true}', json: async () => ({ ok: true }) }); }
      if (url === '/dsh-restart/light') return okRes({ ok: true, json: async () => lightObj });
      if (url === '/dsh-restart/usage') return okRes({ ok: true, json: async () => ({ ok: true, avg: null }) });
      if (url === '/dsh-restart/budget') return okRes({ ok: true, json: async () => ({ ok: true, spentYuan: 0, rounds: 0 }) });
      return okRes({ ok: true, json: async () => ({ ok: true, config: {}, version: '1.2.2' }) });
    },
    setTimeout(fn, ms) { const id = ++timerSeq; timers.set(id, { fn, at: now + (ms || 0) }); return id; },
    clearTimeout(id) { timers.delete(id); },
    setInterval() { return 0; },
    clearInterval() {},
    Promise, JSON, Object, Array, String, Number, Math, Error, RegExp, Map, Set, KeyboardEvent: function KeyboardEvent(type, opt) { return Object.assign({ type: type }, opt || {}); },
  };
  sandbox.globalThis = sandbox;
  sandbox.window.document = sandbox.document;
  function okRes(r) { const body = Object.assign({}, r); if (body.json) { const j = body.json; body.text = async () => JSON.stringify(await j()); } return Promise.resolve(Object.assign({ ok: true, status: 200, text: async () => '{}' }, r, { text: body.text || (async () => JSON.stringify(r)) })); }

  async function flushMicro(n = 80) { for (let i = 0; i < n; i++) await Promise.resolve(); }
  async function advance(ms) {
    const target = now + ms;
    for (let guard = 0; guard < 400; guard++) {
      await flushMicro();
      let next = null;
      for (const [id, t] of timers) if (t.at <= target && (!next || t.at < next.t.at)) next = { id, t };
      if (!next) break;
      timers.delete(next.id);
      now = next.t.at;
      next.t.fn();
    }
    now = target;
    await flushMicro();
  }
  function load() {
    vm.runInNewContext(clientSrc, sandbox, { filename: 'client.js' });
    const moduleExports = sandbox.__factory(function () { throw new Error('no react'); });
    return moduleExports;
  }
  return { load, advance, composerEl, marks, posts, calls, ls, state };
}

function applyExp(env, exp) {
  exp.apply({ get(name) { return name === 'uiWorkspace' ? { openSession() {} } : null; } });
}

// 场景 D：没装红绿灯插件（exists=false, ready=false）→ 不等，直接发送
{
  console.log('== 场景 D：没装 dsh-bili-light ==');
  const light = { ok: true, ready: false, exists: false, light: 'unknown', checking: false, ageMs: null, why: '没有 bili-light 状态文件（红绿灯未就绪）' };
  const env = makeEnv(light);
  applyExp(env, env.load());
  await env.advance(1500);
  ok('D: 回填写入输入框', env.marks.some(m => /DSHRESTART_RESTORE_OK/.test(m)));
  await env.advance(9000);
  ok('D: 有 LIGHT_SKIP 标记（没装红绿灯，直接发）', env.marks.some(m => /DSHRESTART_LIGHT_SKIP/.test(m)));
  ok('D: 没有 SUBMIT_WAIT', !env.marks.some(m => /DSHRESTART_SUBMIT_WAIT/.test(m)));
  ok('D: 没有 LIGHT_READY', !env.marks.some(m => /DSHRESTART_LIGHT_READY/.test(m)));
  ok('D: 自动发送成功（SUBMIT_OK / autoSubmitted）', env.marks.some(m => /DSHRESTART_SUBMIT_OK/.test(m)) || env.posts.some(p => p.url === '/dsh-restart/stage' && p.body && p.body.stage === 'autoSubmitted'));
  ok('D: 消费了接续记录', env.posts.some(p => p.url === '/dsh-restart/pending' && p.body && p.body.consume === true));
}

// 场景 E：装了但没绿（exists=true, ready=false）→ 继续等，不发送
{
  console.log('== 场景 E：装了没绿 ==');
  const light = { ok: true, ready: false, exists: true, light: 'red', checking: false, ageMs: 100, why: 'light=red' };
  const env = makeEnv(light);
  applyExp(env, env.load());
  await env.advance(8000);
  ok('E: 有 SUBMIT_WAIT（等待红绿灯）', env.marks.some(m => /DSHRESTART_SUBMIT_WAIT/.test(m)));
  ok('E: 没有 SUBMIT_OK', !env.marks.some(m => /DSHRESTART_SUBMIT_OK/.test(m)));
  ok('E: 没有 LIGHT_SKIP', !env.marks.some(m => /DSHRESTART_LIGHT_SKIP/.test(m)));
  ok('E: 没有 autoSubmitted', !env.posts.some(p => p.body && p.body.stage === 'autoSubmitted'));
  ok('E: 输入框里的字还在', env.composerEl.innerText.includes('这是一段接续文本'));
}

// 场景 F：装了且绿（exists=true, ready=true）→ 照旧 LIGHT_READY 后发送
{
  console.log('== 场景 F：装了且绿 ==');
  const light = { ok: true, ready: true, exists: true, light: 'green', checking: false, ageMs: 500 };
  const env = makeEnv(light);
  applyExp(env, env.load());
  await env.advance(9000);
  console.log('F marks', JSON.stringify(env.marks));
  ok('F: 有 LIGHT_READY', env.marks.some(m => /DSHRESTART_LIGHT_READY/.test(m)));
  ok('F: 自动发送成功', env.marks.some(m => /DSHRESTART_SUBMIT_OK/.test(m)) || env.posts.some(p => p.body && p.body.stage === 'autoSubmitted'));
}

console.log(`\n通过 ${pass}，失败 ${fail}`);
process.exit(fail ? 1 : 0);
