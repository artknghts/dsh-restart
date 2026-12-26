import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const idx = fs.readFileSync(path.join(root, 'index.js'), 'utf8');
const client = fs.readFileSync(path.join(root, 'lib/client.js'), 'utf8');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const plugin = JSON.parse(fs.readFileSync(path.join(root, 'dsh.plugin.json'), 'utf8'));
const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');

let pass = 0, fail = 0;
function ok(name, cond) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name); }
}

console.log('== 1.2.1 接续只回填到发起重启的会话 ==');

// 版本与文档
ok('版本一致：package / plugin / client', /^1\.2\.\d+$/.test(pkg.version) && plugin.version === pkg.version && client.includes('var VERSION = "' + pkg.version + '";'));
ok('README 记了 1.2.1', /\*\*1\.2\.1\*\*/.test(readme) && /pendingSessionId/.test(readme) && /openSession/.test(readme));

// 宿主：快照带上记录归属
ok('快照新增 pendingSessionId，取自记录的 sessionId', /pendingSessionId: rec \? String\(rec\.sessionId \|\| ''\) : ''/.test(idx));
ok('快照仍带 pendingId', /pendingId: rec \? rec\.id : null/.test(idx));

// 客户端：会话识别与切回
ok('客户端读 dsh.sessions.current 的 sessionId', /localStorage\.getItem\('dsh\.sessions\.current'\)/.test(client) && /typeof o\.sessionId === 'string' \? o\.sessionId : ''/.test(client));
ok('用 uiWorkspace.openSession 切会话', /HOST_CTX\.get\('uiWorkspace'\)/.test(client) && /ws\.openSession\(sessionId\)/.test(client));
ok('apply 里保存了 ctx', /HOST_CTX = ctx;/.test(client));
ok('ensureSession 等 localStorage 更新（最多 8 秒）', /function ensureSession\(wanted\)/.test(client) && /Date\.now\(\) - t0 > 8000/.test(client));
ok('run() 读 pendingSessionId 并先 ensureSession', /var wanted = String\(state\.pendingSessionId \|\| ''\)/.test(client) && /return ensureSession\(wanted\)\.then/.test(client));
ok('会话对不上 → 跳过并标记 wrong-session，且不消费', /DSHRESTART_RESTORE_SKIP wrong-session /.test(client) && /wrong-session-no-switch/.test(client));
ok('对不上时不插字：insert 在会话核对之后', client.indexOf("DSHRESTART_RESTORE_SKIP wrong-session-no-switch") > 0 && client.indexOf("var r = insert(el, text, state.restoreDraft === 'full')") > client.indexOf("DSHRESTART_RESTORE_SKIP wrong-session-no-switch"));
ok('跳过时 4 秒后重试（最多 8 次）', /setTimeout\(function \(\) \{ run\(attempt \+ 1\); \}, 4000\)/.test(client) && /attempt < 8/.test(client));
ok('RESTORE_OK 标记带上会话 id 与开头', /session=' \+ \(sessNow \|\| '\?'\) \+ ' head=' \+ text\.slice\(0, 20\)/.test(client));
ok('消费带上记录 id', /setTimeout\(function \(\) \{ consume\(state\.pendingId\); \}, 3000\)/.test(client) && /body: JSON\.stringify\(\{ consume: true, id: id \|\| '' \}\)/.test(client));
ok('自动发送前核对当前会话（maybeSubmit）', /function maybeSubmit\(el, text, state, wanted\)/.test(client) && /当前会话已切走（want /.test(client));
ok('等红绿灯期间会话被切走 → 放弃自动发送', /DSHRESTART_SUBMIT_SKIP 当前会话已切走，放弃自动发送/.test(client));
ok('run() 把 wanted 传进 waitLightThenSubmit', /waitLightThenSubmit\(el, text, state, wanted\)/.test(client));

console.log(`\n通过 ${pass}，失败 ${fail}`);
process.exit(fail ? 1 : 0);
