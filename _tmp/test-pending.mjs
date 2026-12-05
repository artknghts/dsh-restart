// 离线验证 0.9.0 热备/冷备生命周期 + 按会话分文件 + AGENTS.md 多记录块
// 用法：node _tmp/test-pending.mjs
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const home = mkdtempSync(join(tmpdir(), 'dsh-restart-test-'));
process.env.DSH_HOME = home;

const m = await import('../lib/pending.mjs');

const results = [];
const check = (name, cond, extra = '') => {
  results.push({ name, ok: !!cond, extra });
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? '  [' + extra + ']' : ''));
};

// 1) 写两条不同会话的热备
const a = m.writePending({ pending: 'A 会话：接着改热备', reason: 'rA', cwd: 'D:\\ws-a', sessionId: 'sess-A' });
const b = m.writePending({ pending: 'B 会话：接着改冷备', reason: 'rB', cwd: 'D:\\ws-b', sessionId: 'sess-B' });
check('hot 目录两条记录', m.listHot().length === 2, 'n=' + m.listHot().length);
check('文件名带 sessionId', existsSync(join(m.hotDir(), 'sess-A.json')), join(m.hotDir(), 'sess-A.json'));
check('A 读得回自己那条', m.readPending({ sessionId: 'sess-A' }).pending.includes('A 会话'));
check('按工作区选记录', m.readPending({ cwd: 'D:\\ws-b' }).pending.includes('B 会话'));
check('默认读最新一条', m.readPending().createdAt === b.createdAt);

// 2) 超时转冷备：把 A 的时间拨回 31 分钟前
const pathA = join(m.hotDir(), 'sess-A.json');
const recA = JSON.parse(readFileSync(pathA, 'utf8'));
recA.createdAt = new Date(Date.now() - 31 * 60 * 1000).toISOString();
writeFileSync(pathA, JSON.stringify(recA, null, 2));
const moved = m.promoteExpired();
check('超时热备被搬走 1 条', moved.length === 1, 'moved=' + moved.length);
check('hot 只剩 B', m.listHot().length === 1 && m.listHot()[0].sessionId === 'sess-B');
check('cold 里有 A', m.listCold().length === 1 && m.listCold()[0].pending.includes('A 会话'));
check('default read 不再返回 A', m.readPending().sessionId !== 'sess-A');
const cold = m.readPending({ cold: true });
check('cold=true 才读冷备', !!cold && cold.pending.includes('A 会话'));

// 3) 冷备 7 天清理
const coldRec = m.listCold()[0];
const coldFile = coldRec.path;
const j = JSON.parse(readFileSync(coldFile, 'utf8'));
j.createdAt = new Date(Date.now() - 8 * 24 * 3600 * 1000).toISOString();
writeFileSync(coldFile, JSON.stringify(j, null, 2));
const p1 = m.purgeCold('2099-01-01');
check('过期冷备被删', p1.removed === 1 && m.listCold().length === 0, JSON.stringify(p1));
const p2 = m.purgeCold('2099-01-01');
check('同一天不重复清', p2.skipped === true);

// 4) 多记录 AGENTS.md 块
writeFileSync(join(m.hotDir(), 'x1.json'), JSON.stringify({ version: 2, createdAt: new Date().toISOString(), pending: '记录一', reason: '', cwd: 'D:\\ws-a', sessionId: 'x1' }, null, 2));
writeFileSync(join(m.hotDir(), 'x2.json'), JSON.stringify({ version: 2, createdAt: new Date().toISOString(), pending: '记录二', reason: '', cwd: 'D:\\ws-a', sessionId: 'x2' }, null, 2));
const wsA = join(home, 'ws-a');
const w1 = m.ensureAgentsBlock(wsA, m.listHot().filter((r) => r.cwd === 'D:\\ws-a'));
const md = readFileSync(join(wsA, 'AGENTS.md'), 'utf8');
check('注入成功', w1.ok && w1.count === 2, JSON.stringify(w1));
check('两条都在同一块', md.includes('记录一') && md.includes('记录二') && (md.match(/dsh-restart:pending:begin/g) || []).length === 1);
const w2 = m.ensureAgentsBlock(wsA, m.listHot().filter((r) => r.cwd === 'D:\\ws-a'));
const md2 = readFileSync(join(wsA, 'AGENTS.md'), 'utf8');
check('重复注入不叠加', (md2.match(/dsh-restart:pending:begin/g) || []).length === 1);
const r = m.removeAgentsBlock(wsA);
check('清块后文件删除', !existsSync(join(wsA, 'AGENTS.md')), JSON.stringify(r));

// 5) 清记录
const cleared = m.clearPending({ all: true });
check('clear all 清掉全部热备', cleared.length >= 2 && m.listHot().length === 0, 'cleared=' + cleared.length);

// 6) 旧单文件迁移
writeFileSync(join(m.pendingRoot ? m.pendingRoot() : join(home, 'restart-dsh', 'pending'), 'restart-pending.json'),
  JSON.stringify({ version: 1, createdAt: new Date().toISOString(), pending: '旧单文件', cwd: 'D:\\ws-old' }, null, 2));
const migrated = m.readPending();
check('旧文件自动迁成热备', !!migrated && migrated.pending === '旧单文件' && m.listHot().length === 1);

const failed = results.filter((x) => !x.ok);
console.log('\n' + (failed.length === 0 ? 'ALL PASS (' + results.length + ')' : 'FAILED ' + failed.length + '/' + results.length));
try { rmSync(home, { recursive: true, force: true }); } catch {}
process.exit(failed.length === 0 ? 0 : 1);
