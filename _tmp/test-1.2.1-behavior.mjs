// 1.2.1 客户端行为测试：用假 DOM / 假定时器 / 假 fetch 跑 lib/client.js 的 run()
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve(import.meta.dirname, '..');
const src = fs.readFileSync(path.join(root, 'lib/client.js'), 'utf8');

let pass = 0, fail = 0;
function ok(name, cond) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name); }
}

function makeEnv({ current, pendingSessionId, withWorkspace, openSwitchTo }) {
  const ls = new Map();
  ls.set('dsh.sessions.current', JSON.stringify({ sessionId: current }));
  const marks = [];      // 所有 mark() 值
  const posts = [];      // 所有 POST 的 {url, body}
  const calls = [];      // 所有 fetch url
  let now = 0, timerSeq = 0;
  const timers = new Map();
  const realDate = Date;
  function FakeDate(...a) { return a.length ? new realDate(...a) : new realDate(baseNow + now); }
  FakeDate.now = () => baseNow + now;
  const baseNow = realDate.parse('2026-12-26T13:00:00Z');

  const composerEl = {
    isContentEditable: true,
    innerText: '',
    getBoundingClientRect: () => ({ width: 600, height: 80, top: 500, left: 100, right: 700, bottom: 580 }),
    focus() {},
    dispatchEvent() { return true; },
    querySelectorAll: () => [],
    closest: () => null,
  };
  let switched = false;
  const workspace = withWorkspace ? {
    openSession(id) {
      calls.push('openSession:' + id);
      if (openSwitchTo) { switched = true; ls.set('dsh.sessions.current', JSON.stringify({ sessionId: openSwitchTo })); }
    },
  } : null;

  const state = {
    pluginVersion: '1.2.1', restoreDraft: 'light', autoSubmit: 'off', restoreDefaultText: '已重启',
    hasPending: true, pendingId: 'rec-1', pending: '这是一段接续文本', pendingSessionId,
    restartArmed: false, guardMaxPerHour: 0, guardSameContentHours: 0, budgetYuan: 0, balanceYuan: 0, lowBalanceStopYuan: 0,
  };
  const light = { ready: true, freshMs: 20000 };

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
      if (url === '/dsh-restart/light') return okRes({ ok: true, json: async () => light });
      if (url === '/dsh-restart/usage') return okRes({ ok: true, json: async () => ({ ok: true, avg: null }) });
      if (url === '/dsh-restart/budget') return okRes({ ok: true, json: async () => ({ ok: true, spentYuan: 0, rounds: 0 }) });
      return okRes({ ok: true, json: async () => ({ ok: true, config: {}, version: '1.2.1' }) });
    },
    setTimeout(fn, ms) { const id = ++timerSeq; timers.set(id, { fn, at: now + (ms || 0) }); return id; },
    clearTimeout(id) { timers.delete(id); },
    setInterval() { return 0; },
    clearInterval() {},
    Promise, JSON, Object, Array, String, Number, Math, Error, RegExp, Map, Set,
  };
  sandbox.globalThis = sandbox;
  sandbox.window.document = sandbox.document;
  function okRes(r) { return Promise.resolve(Object.assign(r, { status: 200 })); }

  async function flushMicro(n = 60) { for (let i = 0; i < n; i++) await Promise.resolve(); }
  async function advance(ms) {
    const target = now + ms;
    for (let guard = 0; guard < 200; guard++) {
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
    vm.runInNewContext(src, sandbox, { filename: 'client.js' });
    const moduleExports = sandbox.__factory(function () { throw new Error('no react'); });
    return moduleExports;
  }
  return { load, advance, composerEl, marks, posts, calls, ls, state, get switched() { return switched; } };
}

// 场景 A：当前开着别的会话，uiWorkspace 可切回发起重启的会话 → 切回、回填、消费带记录 id
{
  const env = makeEnv({ current: 'session-B', pendingSessionId: 'session-A', withWorkspace: true, openSwitchTo: 'session-A' });
  const exp = env.load();
  exp.apply({ get(name) { return name === 'uiWorkspace' ? { openSession(id) { env.calls.push('openSession:' + id); if (id === 'session-A') env.ls.set('dsh.sessions.current', JSON.stringify({ sessionId: 'session-A' })); } } : null; } });
  await env.advance(1200);
  await env.advance(1200);
  ok('A: 调用了 uiWorkspace.openSession(session-A)', env.calls.includes('openSession:session-A'));
  ok('A: 文本写进了输入框', env.composerEl.innerText.includes('这是一段接续文本'));
  ok('A: RESTORE_OK 带 session=session-A', env.marks.some(m => /DSHRESTART_RESTORE_OK .*session=session-A/.test(m)));
  ok('A: 没有 wrong-session 跳过标记', !env.marks.some(m => /wrong-session/.test(m)));
  await env.advance(3500);
  const consume = env.posts.find(p => p.url === '/dsh-restart/pending' && p.body && p.body.consume === true);
  ok('A: 消费记录带上 id=rec-1', !!consume && consume.body.id === 'rec-1');
  ok('A: 当前会话持久值已切到 session-A', JSON.parse(env.ls.get('dsh.sessions.current')).sessionId === 'session-A');
}

// 场景 B：当前开着别的会话，uiWorkspace 不可用/切不过去 → 不插字、不消费、退避重试
{
  const env = makeEnv({ current: 'session-B', pendingSessionId: 'session-A', withWorkspace: false, openSwitchTo: null });
  const exp = env.load();
  exp.apply({ get() { return null; } });
  await env.advance(1200);
  await env.advance(9000);
  await env.advance(5000);
  ok('B: 输入框保持干净（没把接续写进 session-B）', env.composerEl.innerText === '');
  ok('B: 没有 RESTORE_OK', !env.marks.some(m => /RESTORE_OK/.test(m)));
  ok('B: 有 wrong-session 跳过标记', env.marks.some(m => /DSHRESTART_RESTORE_SKIP wrong-session/.test(m)));
  ok('B: 没有发过 consume', !env.posts.some(p => p.body && p.body.consume === true));
}

// 场景 C：当前就是发起重启的会话 → 不切会话，照常回填
{
  const env = makeEnv({ current: 'session-A', pendingSessionId: 'session-A', withWorkspace: true, openSwitchTo: 'session-A' });
  const exp = env.load();
  exp.apply({ get(name) { return name === 'uiWorkspace' ? { openSession(id) { env.calls.push('openSession:' + id); } } : null; } });
  await env.advance(1200);
  ok('C: 当前会话已匹配时不必切会话', !env.calls.includes('openSession:session-A'));
  ok('C: 文本写进了输入框', env.composerEl.innerText.includes('这是一段接续文本'));
  ok('C: RESTORE_OK 带 session=session-A', env.marks.some(m => /DSHRESTART_RESTORE_OK .*session=session-A/.test(m)));
  await env.advance(3500);
  ok('C: 消费记录带上 id=rec-1', env.posts.some(p => p.body && p.body.consume === true && p.body.id === 'rec-1'));
}

console.log(`\n通过 ${pass}，失败 ${fail}`);
process.exit(fail ? 1 : 0);
