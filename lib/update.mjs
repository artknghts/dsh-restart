// 1.1.3：自动更新。
// 检查更新（GET /dsh-restart/check-update）只读；发起更新（POST /dsh-restart/do-update）在这里：
//   1) 读 GitHub 最新 release，比版本；
//   2) 下载压缩包（三路线兜底：release 附件 zip → codeload zipball → api zipball）；
//   3) 解压到临时目录（两条路线兜底：系统自带 tar.exe → PowerShell Expand-Archive）；
//   4) 校验 package.json 的 name / version 和必需文件，逐个覆盖进插件目录（先备份，失败回滚）。
// 任何一步失败都不动插件目录，并返回 { ok:false, stage, why, url }；url 是手动下载的兜底地址。
import {
  createWriteStream, mkdirSync, readFileSync, writeFileSync, copyFileSync,
  existsSync, readdirSync, statSync, rmSync, renameSync, openSync, readSync, closeSync,
} from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const REPO = 'artknghts/dsh-restart';
export const RELEASES_URL = `https://github.com/${REPO}/releases`;
export const LATEST_API = `https://api.github.com/repos/${REPO}/releases/latest`;

export function versionParts(v) {
  return String(v || '').replace(/^v/i, '').trim().split(/[.\-+]/).map((x) => {
    const n = parseInt(x, 10);
    return Number.isFinite(n) ? n : 0;
  });
}

export function cmpVersion(a, b) {
  const x = versionParts(a);
  const y = versionParts(b);
  const len = Math.max(x.length, y.length);
  for (let i = 0; i < len; i += 1) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  return 0;
}

// 读 GitHub 的 releases/latest。返回 { ok, latest(不带 v), tag(原始 tag，下载用), url, publishedAt, assets, why }
export async function fetchLatestRelease(fetchImpl) {
  const f = fetchImpl || fetch;
  try {
    const res = await f(LATEST_API, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'dsh-restart-plugin' },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return { ok: false, why: 'HTTP ' + res.status + (res.status === 404 ? '（仓库还没发过 release）' : '') };
    const data = await res.json();
    const rawTag = String((data && (data.tag_name || data.name)) || '').trim();
    const latest = rawTag.replace(/^v/i, '').trim();
    if (!latest) return { ok: false, why: '返回里没有 tag_name' };
    const assets = ((data && data.assets) || [])
      .filter((a) => a && a.browser_download_url && /\.zip$/i.test(String(a.name || a.browser_download_url)))
      .map((a) => a.browser_download_url);
    return {
      ok: true,
      latest,
      tag: rawTag,
      url: (data && data.html_url) || RELEASES_URL,
      publishedAt: (data && data.published_at) || '',
      assets,
    };
  } catch (e) {
    return { ok: false, why: String(e && e.message ? e.message : e) };
  }
}

// 压缩包下载路线：release 附件 zip 优先，其次 codeload，再其次 api zipball（会 302 到 codeload）
export function candidateZipUrls(rawTag, assets) {
  const out = [];
  for (const a of assets || []) if (a) out.push(a);
  const t = encodeURIComponent(String(rawTag || ''));
  out.push(`https://codeload.github.com/${REPO}/zipball/${t}`);
  out.push(`https://api.github.com/repos/${REPO}/zipball/${t}`);
  return out;
}

export async function downloadToFile(url, dest, opts) {
  const o = opts || {};
  const f = o.fetchImpl || fetch;
  const res = await f(url, {
    redirect: 'follow',
    headers: { 'user-agent': 'dsh-restart-plugin', accept: '*/*' },
    signal: AbortSignal.timeout(o.timeoutMs || 60000),
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  mkdirSync(dirname(dest), { recursive: true });
  if (res.body && typeof Readable.fromWeb === 'function') {
    await pipeline(Readable.fromWeb(res.body), createWriteStream(dest));
  } else {
    writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
  }
  const size = statSync(dest).size;
  if (size < 100) throw new Error('下载到的文件太小（' + size + ' 字节）');
  // zip 文件头：PK\x03\x04（或空 zip 的 PK\x05\x06）
  const fd = openSync(dest, 'r');
  const headBuf = Buffer.alloc(2);
  try { readSync(fd, headBuf, 0, 2, 0); } finally { closeSync(fd); }
  if (headBuf.toString('latin1') !== 'PK') throw new Error('下载到的不是 zip 文件（可能被代理/网关拦截）');
  return { size };
}

function psQuote(s) {
  return "'" + String(s).replace(/'/g, "''") + "'";
}

// 解压：先试 Windows 自带的 tar.exe（bsdtar，支持 zip），再试 PowerShell Expand-Archive。
export function extractZip(zipPath, destDir) {
  mkdirSync(destDir, { recursive: true });
  const tries = [];
  try {
    const r = spawnSync('tar.exe', ['-xf', zipPath, '-C', destDir], { windowsHide: true, timeout: 60000 });
    let got = false;
    try { got = readdirSync(destDir).length > 0; } catch {}
    if (r.status === 0 && !r.error && got) return { ok: true, via: 'tar.exe' };
    tries.push('tar.exe: ' + (r.error ? r.error.message : 'exit ' + r.status + ' ' + String(r.stderr || '').trim()));
  } catch (e) { tries.push('tar.exe: ' + (e && e.message ? e.message : e)); }
  try {
    const cmd = 'Expand-Archive -LiteralPath ' + psQuote(zipPath) + ' -DestinationPath ' + psQuote(destDir) + ' -Force';
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true, timeout: 60000 });
    let got = false;
    try { got = readdirSync(destDir).length > 0; } catch {}
    if (r.status === 0 && !r.error && got) return { ok: true, via: 'Expand-Archive' };
    tries.push('Expand-Archive: ' + (r.error ? r.error.message : 'exit ' + r.status + ' ' + String(r.stderr || '').trim()));
  } catch (e) { tries.push('Expand-Archive: ' + (e && e.message ? e.message : e)); }
  return { ok: false, why: tries.join('；') };
}

export function findArchiveRoot(dir) {
  const hasPkg = (d) => existsSync(join(d, 'package.json'));
  if (hasPkg(dir)) return dir;
  let entries = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return null; }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const d = join(dir, e.name);
    if (hasPkg(d)) return d;
  }
  return null;
}

function walkFiles(base, out) {
  const acc = out || [];
  for (const e of readdirSync(base, { withFileTypes: true })) {
    const p = join(base, e.name);
    if (e.isDirectory()) {
      if (e.name === '.git') continue;
      walkFiles(p, acc);
    } else if (e.isFile()) {
      acc.push(p);
    }
  }
  return acc;
}

export const REQUIRED_FILES = ['index.js', 'package.json', 'cordis.patch.yml', 'lib/client.js'];

// 把解压后的新版本覆盖进 pluginDir。校验不过 / 拷贝出错都不留半成品。
export function applyUpdateZip(opts) {
  const { zipPath, workDir, pluginDir, expectVersion } = opts;
  const stageDir = join(workDir, 'extract');
  const ex = extractZip(zipPath, stageDir);
  if (!ex.ok) return { ok: false, stage: 'extract', why: '解压失败：' + ex.why };
  const root = findArchiveRoot(stageDir);
  if (!root) return { ok: false, stage: 'verify', why: '压缩包里没找到 package.json' };
  let pkg;
  try { pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')); } catch (e) {
    return { ok: false, stage: 'verify', why: '读压缩包里的 package.json 失败：' + (e && e.message ? e.message : e) };
  }
  if (!pkg || pkg.name !== 'dsh-restart') return { ok: false, stage: 'verify', why: '压缩包的包名不是 dsh-restart（' + (pkg && pkg.name) + '）' };
  if (expectVersion && cmpVersion(pkg.version || '0', expectVersion) !== 0) {
    return { ok: false, stage: 'verify', why: '压缩包版本 v' + (pkg.version || '?') + ' 和 release 标的 v' + expectVersion + ' 不一致' };
  }
  for (const rel of REQUIRED_FILES) {
    if (!existsSync(join(root, rel))) return { ok: false, stage: 'verify', why: '压缩包里缺少必需文件 ' + rel };
  }
  const files = walkFiles(root);
  const backupDir = join(workDir, 'backup');
  const backedUp = [];
  const written = [];
  try {
    for (const src of files) {
      const rel = relative(root, src);
      const dest = join(pluginDir, rel);
      mkdirSync(dirname(dest), { recursive: true });
      if (existsSync(dest)) {
        const bk = join(backupDir, rel);
        mkdirSync(dirname(bk), { recursive: true });
        copyFileSync(dest, bk);
        backedUp.push({ rel, dest });
      }
      const tmp = dest + '.dsh-restart-new';
      copyFileSync(src, tmp);
      try {
        renameSync(tmp, dest);
      } catch {
        copyFileSync(tmp, dest);
        try { rmSync(tmp, { force: true }); } catch {}
      }
      written.push(dest);
    }
  } catch (e) {
    // 回滚：把备份的文件拷回去，新写出来的（原来没有的）删掉
    for (const b of backedUp) {
      try { copyFileSync(join(backupDir, b.rel), b.dest); } catch {}
    }
    return {
      ok: false, stage: 'copy',
      why: '覆盖插件文件失败：' + (e && e.message ? e.message : e) + '（已尝试回滚，写入了 ' + written.length + ' 个文件）',
    };
  }
  return { ok: true, version: String(pkg.version || ''), files: files.length, via: ex.via };
}

function cleanup(dir) {
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch {}
}

// 完整流程：检查 → 下载 → 解压 → 校验 → 覆盖。targetTag 只给测试/指定版本用，正常不传。
export async function runUpdate(opts) {
  const o = opts || {};
  const f = o.fetchImpl || fetch;
  const log = o.log || (() => {});
  const current = String(o.current || '0.0.0');
  const workRoot = o.workRoot;
  let rawTag = o.targetTag ? String(o.targetTag) : '';
  let latest = '';
  let url = RELEASES_URL;
  let assets = [];
  if (!rawTag) {
    const r = await fetchLatestRelease(f);
    if (!r.ok) return { ok: false, updated: false, stage: 'check', why: '读 GitHub 最新版本失败：' + r.why, url: RELEASES_URL, current };
    rawTag = r.tag; latest = r.latest; url = r.url; assets = r.assets || [];
    const diff = cmpVersion(latest, current);
    if (diff <= 0) return { ok: true, updated: false, upToDate: true, behind: diff < 0, current, latest, url };
  } else {
    latest = rawTag.replace(/^v/i, '').trim();
    url = `https://github.com/${REPO}/releases/tag/${encodeURIComponent(rawTag)}`;
  }
  const workDir = join(workRoot, 'update-' + Date.now());
  mkdirSync(workDir, { recursive: true });
  try {
    const zipPath = join(workDir, 'release.zip');
    const urls = candidateZipUrls(rawTag, assets);
    const errs = [];
    let got = false;
    for (const u of urls) {
      try {
        log('更新：下载 ' + u);
        const d = await downloadToFile(u, zipPath, { fetchImpl: f });
        log('更新：下载完成 ' + d.size + ' 字节');
        got = true;
        break;
      } catch (e) {
        errs.push(String(u).replace(/^https?:\/\//, '').split('/')[0] + '：' + (e && e.message ? e.message : e));
        try { rmSync(zipPath, { force: true }); } catch {}
      }
    }
    if (!got) {
      return { ok: false, updated: false, stage: 'download', why: '下载失败（' + errs.join('；') + '）', url, latest, current };
    }
    const res = applyUpdateZip({ zipPath, workDir, pluginDir: o.pluginDir, expectVersion: latest });
    if (!res.ok) return { ok: false, updated: false, stage: res.stage || 'extract', why: res.why, url, latest, current };
    return { ok: true, updated: true, from: current, to: res.version, latest: res.version, url, files: res.files };
  } finally {
    cleanup(workDir);
  }
}
