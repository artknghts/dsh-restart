// 验证兜底核对的核心判断（与 index.js 的 finalOutputAfter 同一套逻辑）
import { openSync, readSync, closeSync, statSync } from 'node:fs';
import zlib from 'node:zlib';

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

function finalOutputAfter(file, sinceMs) {
  if (!file || typeof zlib.zstdDecompressSync !== 'function') return { ok: false, why: 'no-zstd' };
  const size = statSync(file).size;
  const start = Math.max(0, size - 512 * 1024);
  const buf = Buffer.alloc(size - start);
  const fd = openSync(file, 'r');
  try { readSync(fd, buf, 0, buf.length, start); } finally { closeSync(fd); }
  const offs = [];
  for (let i = buf.indexOf(ZSTD_MAGIC, 0); i !== -1; i = buf.indexOf(ZSTD_MAGIC, i + 4)) offs.push(i);
  for (let k = offs.length - 1; k >= 0; k--) {
    const end = k + 1 < offs.length ? offs[k + 1] : buf.length;
    let text = '';
    try { text = zlib.zstdDecompressSync(buf.subarray(offs[k], end)).toString('utf8'); } catch { continue; }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      let j; try { j = JSON.parse(line); } catch { continue; }
      if (!j || !(j.time > sinceMs)) continue;
      if (j.type === 'turn/end') return { ok: true, why: 'turn/end@' + new Date(j.time).toISOString() };
      if (j.type === 'assistant/message') {
        const c = (j.data && j.data.message && j.data.message.content) || [];
        const hasText = c.some((b) => b && b.type === 'text' && String(b.text || '').trim());
        const hasTool = c.some((b) => b && b.type === 'tool-call');
        if (hasText && !hasTool) return { ok: true, why: 'assistant-final@' + new Date(j.time).toISOString() };
      }
    }
  }
  return { ok: false, why: 'none' };
}

const file = process.argv[2];
const t1 = finalOutputAfter(file, 0);
const t2 = finalOutputAfter(file, Date.now() + 3600e3);
console.log('size', statSync(file).size);
console.log('since=0        ->', JSON.stringify(t1), t1.ok ? 'PASS' : 'FAIL');
console.log('since=future   ->', JSON.stringify(t2), !t2.ok ? 'PASS' : 'FAIL');
process.exit(t1.ok && !t2.ok ? 0 : 1);
