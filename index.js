import { defineToolCompat } from './define-tool.js';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  writePending, readPending, clearPending,
  ensureAgentsBlock, removeAgentsBlock, describe,
} from './lib/pending.mjs';

export const inject = ['tools'];

const here = dirname(fileURLToPath(import.meta.url));
const RESTART_PS1 = join(here, 'scripts', 'restart.ps1');
const RELAUNCH_PS1 = join(here, 'scripts', 'relaunch.ps1');

// 已武装但尚未触发的重启请求（每次只会有一个）
let armed = null;

function spawnRestart(delaySeconds, reason) {
  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', RESTART_PS1,
     '-DelaySeconds', String(delaySeconds), '-Reason', reason, '-RelaunchScript', RELAUNCH_PS1],
    { detached: true, stdio: 'ignore', windowsHide: true },
  );
  child.unref();
}

const CHECKLIST = [
  '① 要交付的东西已经写进文件（不是只在你脑子里）',
  '② 这一轮想对用户说的话已经写完（重启会掐断未发出的回复）',
  '③ 待执行记录（pending）已经准备好，重启后能据此接着做',
];

function checklistText() {
  return '调用 restart_dsh 前必须逐项确认：\n' + CHECKLIST.join('\n');
}

export function apply(ctx) {
  // 启动时：把上次留下的待执行顶进工作区 AGENTS.md（幂等）
  let startupNote = '';
  try {
    const rec = readPending();
    if (rec && rec.fresh) {
      const r = ensureAgentsBlock(rec.cwd || process.cwd(), rec);
      startupNote = r.ok ? ('已把待执行写入 ' + r.file) : ('待执行存在但写入失败：' + r.reason);
      process.stderr.write('[dsh-restart] ' + startupNote + '\n');
    }
  } catch (err) {
    process.stderr.write('[dsh-restart] 启动检查待执行失败：' + (err && err.message ? err.message : err) + '\n');
  }

  // 关键：只在"本回合即将结束"时才真正重启，避免半道掐断输出
  ctx.on('agent/turn-stopping', () => {
    if (!armed) return;
    const a = armed;
    armed = null;
    try {
      spawnRestart(5, a.reason);
      process.stderr.write('[dsh-restart] 回合结束，5 秒后重启（原因：' + a.reason + '）\n');
    } catch (err) {
      process.stderr.write('[dsh-restart] 拉起重启脚本失败：' + (err && err.message ? err.message : err) + '\n');
    }
  });

  ctx.tools.register(defineToolCompat({
    name: 'restart_dsh',
    description:
      '在本回合【结束时】重启本机 DSH。它不会立刻动手：调用只做"武装"，等 agent/turn-stopping（本回合收尾）后 5 秒才关进程并拉起新实例，'
      + '所以回复能正常发出。调用前必须先过三项检查（参数 dataSaved/outputDone/pendingWritten 全部 true 才会受理）：'
      + CHECKLIST.join('；') + '。'
      + 'pending 会写进 DSH_HOME/restart-pending.json，并在重启后出现在工作区 AGENTS.md 顶部，供下一轮接着做。',
    parameters: {
      pending: { type: 'string', description: '重启后要接着做的事（必填，建议 3-5 行）' },
      dataSaved: { type: 'boolean', description: '确认①：要交付的东西已写进文件' },
      outputDone: { type: 'boolean', description: '确认②：本轮要说的话已写完' },
      pendingWritten: { type: 'boolean', description: '确认③：待执行记录已写好' },
      reason: { type: 'string', description: '为什么重启，会写进日志与待执行记录' },
      cwd: { type: 'string', description: '把待执行写进哪个工作区的 AGENTS.md，默认当前工作目录' },
    },
    output: { schema: {}, render: (r) => ({ type: 'text', text: String(r && r.text ? r.text : '') }) },
    execute: async (args = {}) => {
      const flags = [args.dataSaved, args.outputDone, args.pendingWritten];
      if (!flags.every((v) => v === true)) {
        return { text: '拒绝武装：三项检查没有全部确认。\n' + checklistText() + '\n\n补齐 dataSaved / outputDone / pendingWritten 都为 true 后再调用。' };
      }
      const pendingText = String(args.pending || '').trim();
      if (pendingText === '') {
        return { text: '拒绝武装：pending 不能为空——重启后没有它，下一轮就不知道该接着做什么。' };
      }
      const reason = String(args.reason || '');
      const cwd = String(args.cwd || process.cwd());
      const rec = writePending({ pending: pendingText, reason, cwd });
      const w = ensureAgentsBlock(cwd, rec);
      armed = { reason, cwd, at: Date.now() };
      const lines = [
        '已武装重启：本回合结束（turn-stopping）后 5 秒执行。',
        '待执行已写入 ' + rec.path + '（' + pendingText.length + ' 字）',
        w.ok ? ('并注入 ' + w.file + '，重启后新会话一进来就能看到。') : ('但注入 AGENTS.md 失败：' + w.reason),
        '若在回合结束前反悔：调用 pending_clear 即可撤销武装并清掉记录。',
      ];
      if (startupNote) lines.push('（启动时另有一条提示：' + startupNote + '）');
      return { text: lines.join('\n') };
    },
  }));

  ctx.tools.register(defineToolCompat({
    name: 'pending_read',
    description: '读上一次重启前留下的"待执行"。clear=true 时读完即清（同时删掉 AGENTS.md 里那段标记块）。',
    parameters: { clear: { type: 'boolean', description: '读完后是否清除，默认 false' } },
    output: { schema: {}, render: (r) => ({ type: 'text', text: String(r && r.text ? r.text : '') }) },
    execute: async (args = {}) => {
      const rec = readPending();
      const body = describe(rec);
      if (!rec) return { text: body };
      if (args.clear === true) {
        clearPending();
        const r = removeAgentsBlock(rec.cwd || process.cwd());
        return { text: body + (r.ok ? '\n\n（已清除记录与 AGENTS.md 里的标记块）' : ('\n\n（记录已清，但 AGENTS.md 清理失败：' + r.reason + '）')) };
      }
      return { text: body };
    },
  }));

  ctx.tools.register(defineToolCompat({
    name: 'pending_clear',
    description: '撤销尚未触发的重启武装，并清掉待执行记录与 AGENTS.md 里那段标记块。',
    parameters: {},
    output: { schema: {}, render: (r) => ({ type: 'text', text: String(r && r.text ? r.text : '') }) },
    execute: async () => {
      const wasArmed = armed !== null;
      armed = null;
      const rec = readPending();
      const had = clearPending();
      const r = removeAgentsBlock((rec && rec.cwd) || process.cwd());
      const parts = [];
      parts.push(wasArmed ? '已撤销重启武装。' : '当前没有已武装的重启。');
      parts.push(had ? ('待执行记录已清；AGENTS.md 清理=' + (r.ok ? (r.deleted ? '整文件已删' : '已删标记块') : ('失败：' + r.reason))) : '本来就没有待执行记录。');
      return { text: parts.join(' ') };
    },
  }));
}

export default apply;