// 兜底核对的回归测试：直接测 lib/final-output.mjs（生产代码），不再复制一份逻辑。
// 用例：取一份真实的会话日志，since=0 应判定「已落盘」，since=未来应判定「没落盘」。
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { finalOutputAfter } from '../lib/final-output.mjs';

const home = process.env.DSH_HOME
  || (process.env.USERPROFILE ? join(process.env.USERPROFILE, '.dsh') : '');
const sessions = join(home, 'sessions');

// 找一份「已经收过尾（有最终输出）」的会话日志当样本：最新那份可能正处在回合中途，不能拿它判 since=0。
function newestLog() {
  const cands = [];
  let ws = [];
  try { ws = readdirSync(sessions); } catch { return ''; }
  for (const w of ws) {
    let ids = [];
    try { ids = readdirSync(join(sessions, w)); } catch { continue; }
    for (const id of ids) {
      for (const f of ['session.v4.jsonl.zstd', 'session.jsonl.zstd']) {
        const p = join(sessions, w, id, f);
        try {
          const st = statSync(p);
          if (st.isFile()) cands.push({ p, t: st.mtimeMs });
        } catch {}
      }
    }
  }
  cands.sort((a, b) => b.t - a.t);
  for (const x of cands) { if (finalOutputAfter(x.p, 0)) return x.p; }
  return '';
}

const file = process.argv[2] || newestLog();
if (!file) {
  console.log('SKIP 没有找到会话日志（$DSH_HOME/sessions 为空）');
  process.exit(0);
}

let pass = 0, fail = 0;
const ok = (n, c) => { c ? (pass++, console.log('  PASS  ' + n)) : (fail++, console.log('  FAIL  ' + n)); };

const t1 = finalOutputAfter(file, 0);
const t2 = finalOutputAfter(file, Date.now() + 3600e3);
const t3 = finalOutputAfter('', 0);
const t4 = finalOutputAfter(join(home, 'no-such-file.zstd'), 0);

ok('since=0 判定已有最终输出', t1 === true);
ok('since=未来 判定还没有', t2 === false);
ok('空路径返回 false', t3 === false);
ok('不存在的文件返回 false', t4 === false);

console.log(`\n${pass} passed, ${fail} failed  (file: ${file})`);
process.exit(fail ? 1 : 0);
