import { defineToolCompat } from './define-tool.js';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

export const inject = ['tools'];

const here = dirname(fileURLToPath(import.meta.url));
const RESTART_PS1 = join(here, 'scripts', 'restart.ps1');
const RELAUNCH_PS1 = join(here, 'scripts', 'relaunch.ps1');

export function apply(ctx) {
  const tool = defineToolCompat({
    name: 'restart_dsh',
    description:
      '重启本机的 DSH（DeepSeek Harness）。用于命令行工具卡死、插件刚装好需要重新加载等场合。'
      + '⚠️ 这是"自杀式"动作：调用后本回合会在 delaySeconds 秒后被强制结束，未落盘的结论会丢。'
      + '只应当在把要说的话说完、把关键状态写进文件之后，作为最后一步调用。',
    parameters: {
      delaySeconds: { type: 'number', description: '延迟多少秒后重启，默认 30，范围 5-300' },
      reason: { type: 'string', description: '为什么重启，会写进日志' },
    },
    output: { schema: {}, render: (r) => ({ type: 'text', text: String(r?.text ?? '') }) },
    execute: async (args = {}) => {
      const delay = Math.min(300, Math.max(5, Number(args.delaySeconds ?? 30)));
      const reason = String(args.reason ?? '');
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', RESTART_PS1,
         '-DelaySeconds', String(delay), '-Reason', reason, '-RelaunchScript', RELAUNCH_PS1],
        { detached: true, stdio: 'ignore', windowsHide: true },
      );
      child.unref();
      return { text: `已排定重启：${delay} 秒后关闭 DSH 并拉起新实例。` };
    },
  });
  ctx.tools.register(tool);
}

export default apply;