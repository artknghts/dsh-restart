// 兜底核对：判断「本回合的最终输出是否已落盘」。
// 读会话日志尾部 512KB，按 zstd 帧从后往前解压，只看 time > sinceMs 的记录：
//   - turn/end → 本回合已结束，输出（含「无需输出」）已定稿；
//   - 只有 text、没有 tool-call 的 assistant/message → 收尾正文已经写出来了。
// 读不到日志 / 运行时没有 zstd 时返回 false，调用方据此退回「只等 turn-stopping」。
import { openSync, readSync, closeSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const zstd = (() => {
  try { return createRequire(import.meta.url)('node:zlib'); } catch { return null; }
})();

export function finalOutputAfter(file, sinceMs) {
  if (!file || !zstd || typeof zstd.zstdDecompressSync !== 'function') return false;
  let buf;
  try {
    const size = statSync(file).size;
    const start = Math.max(0, size - 512 * 1024);
    buf = Buffer.alloc(size - start);
    const fd = openSync(file, 'r');
    try { readSync(fd, buf, 0, buf.length, start); } finally { closeSync(fd); }
  } catch { return false; }
  const offs = [];
  for (let i = buf.indexOf(ZSTD_MAGIC, 0); i !== -1; i = buf.indexOf(ZSTD_MAGIC, i + 4)) offs.push(i);
  for (let k = offs.length - 1; k >= 0; k--) {
    const end = k + 1 < offs.length ? offs[k + 1] : buf.length;
    let text = '';
    try { text = zstd.zstdDecompressSync(buf.subarray(offs[k], end)).toString('utf8'); } catch { continue; }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      let j; try { j = JSON.parse(line); } catch { continue; }
      if (!j || !(j.time > sinceMs)) continue;
      if (j.type === 'turn/end') return true;
      if (j.type === 'assistant/message') {
        const c = (j.data && j.data.message && j.data.message.content) || [];
        const hasText = c.some((b) => b && b.type === 'text' && String(b.text || '').trim());
        const hasTool = c.some((b) => b && b.type === 'tool-call');
        if (hasText && !hasTool) return true;
      }
    }
  }
  return false;
}
