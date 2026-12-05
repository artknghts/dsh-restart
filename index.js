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

export function apply(ctx) {
  // 启动时：上一次若留下了未消费的待执行，把它顶进工作区 AGENTS.md（幂等，不会重复叠加）
  let startupNote = '';
  try {
    const rec = readPending();
    if (rec && rec.fresh) {
      const r = ensureAgentsBlock(rec.cwd || process.cwd(), rec);
      startupNote = r.ok ? `已把待执行写入 ${r.file}` : `待执行存在但写入失败：${r.reason}`;
      process.stderr.write(`[dsh-restart] ${startupNote}\n`);
    }
  } catch (err) {
    process.stderr.write(`[dsh-restart] 启动检查待执行失败：${err?.message ?? err}\n`);
  }

  ctx.tools.register(defineToolCompat({
    name: 'restart_dsh',
    description:
      '重启本机的 DSH（DeepSeek Harness）。用于命令行工具卡死、插件刚装好需要重新加载等场合。'
      + '⚠️ 这是"自杀式"动作：调用后本回合会在 delaySeconds 秒后被强制结束，未落盘的结论会丢。'
      + '只应当在把要说的话说完、把关键状态写进文件之后，作为最后一步调用。'
      + '可选 pending：把"重启后要接着做的事"写下来。它会被存到 DSH_HOME/restart-pending.json，'
      + '并在重启后自动出现在工作区的 AGENTS.md 顶部，让下一轮（或下一个会话）一进来就能看到；'
      + '读完用 pending_read 清掉。',
    parameters: {
      delaySeconds: { type: 'number', description: '延迟多少秒后重启，默认 30，范围 5-300' },
      reason: { type: 'string', description: '为什么重启，会写进日志与待执行记录' },
      pending: { type: 'string', description: '重启后要接着做的事（自由文本，建议 3-5 行以内）' },
      cwd: { type: 'string', description: '把待执行写进哪个工作区的 AGENTS.md，默认当前工作目录' },
    },
    output: { schema: {}, render: (r) => ({ type: 'text', text: String(r?.text ?? '') }) },
    execute: async (args = {}) => {
      const delay = Math.min(300, Math.max(5, Number(args.delaySeconds ?? 30)));
      const reason = String(args.reason ?? '');
      const cwd = String(args.cwd ?? process.cwd());
      const pendingText = String(args.pending ?? '').trim();
      const lines = [];

      if (pendingText) {
        const rec = writePending({ pending: pendingText, reason, cwd });
        const w = ensureAgentsBlock(cwd, rec);
        lines.push(`已记录待执行（${pendingText.length} 字）→ ${rec.path}`);
        lines.push(w.ok ? `并写入 ${w.file}，重启后下一轮会自带这段。` : `但写入 AGENTS.md 失败：${w.reason}`);
      } else {
        lines.push('未提供 pending：重启后不会有自动接续的提示。');
      }

      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', RESTART_PS1,
         '-DelaySeconds', String(delay), '-Reason', reason, '-RelaunchScript', RELAUNCH_PS1],
        { detached: true, stdio: 'ignore', windowsHide: true },
      );
      child.unref();
      lines.push(`已排定重启：${delay} 秒后关闭 DSH 并拉起新实例。`);
      if (startupNote) lines.push(`（启动时另有一条提示：${startupNote}）`);
      return { text: lines.join('\n') };
    },
  }));

  ctx.tools.register(defineToolCompat({
    name: 'pending_read',
    description: '读上一次重启前留下的"待执行"。clear=true 时读完即清（同时删掉 AGENTS.md 里那段标记块）。',
    parameters: {
      clear: { type: 'boolean', description: '读完后是否清除，默认 false' },
    },
    output: { schema: {}, render: (r) => ({ type: 'text', text: String(r?.text ?? '') }) },
    execute: async (args = {}) => {
      const rec = readPending();
      const body = describe(rec);
      if (!rec) return { text: body };
      if (args.clear === true) {
        clearPending();
        const r = removeAgentsBlock(rec.cwd || process.cwd());
        return { text: body + (r.ok ? '\n\n（已清除记录与 AGENTS.md 里的标记块）' : `\n\n（记录已清，但 AGENTS.md 清理失败：${r.reason}）`) };
      }
      return { text: body };
    },
  }));

  ctx.tools.register(defineToolCompat({
    name: 'pending_clear',
    description: '清掉上次重启留下的待执行记录，并把工作区 AGENTS.md 里那段标记块删掉。',
    parameters: {},
    output: { schema: {}, render: (r) => ({ type: 'text', text: String(r?.text ?? '') }) },
    execute: async () => {
      const rec = readPending();
      const had = clearPending();
      const r = removeAgentsBlock(rec?.cwd || process.cwd());
      return { text: had ? `已清除待执行记录；AGENTS.md 清理=${r.ok ? (r.deleted ? '整文件已删' : '已删标记块') : '失败：' + r.reason}` : '本来就没有待执行记录。' };
    },
  }));
}

export default apply;