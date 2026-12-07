import fs from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { child, pathKey } from './source.mjs';
import { fail } from './errors.mjs';

const publishHelper = fileURLToPath(new URL('./native/Publish-Export.ps1', import.meta.url));
export const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
export const statIdentity = stat => ({ ino: stat.ino, birthtimeMs: stat.birthtimeMs });
const fileVersion = stat => ({ ...statIdentity(stat), size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs });
export const sameValue = (left, right) => JSON.stringify(left) === JSON.stringify(right);

export async function ordinary(file, directory = false) {
  const stat = await fs.lstat(file);
  if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile())) {
    fail('TRANSFER_CONTENT_UNSUPPORTED', '导入内容包含链接、目录联接或特殊文件：' + file, { path: file });
  }
  return stat;
}

export async function hashFile(file, signal) {
  await ordinary(file);
  const handle = await fs.open(file, 'r');
  try {
    const before = fileVersion(await handle.stat());
    if (!sameValue(before, fileVersion(await ordinary(file)))) fail('SOURCE_CHANGED', '读取前文件实体变化：' + file);
    const hash = crypto.createHash('sha256');
    let bytes = 0;
    const sink = new Transform({ transform(chunk, encoding, callback) {
      hash.update(chunk); bytes += chunk.length; callback();
    } });
    await pipeline(createReadStream(file, { fd: handle.fd, autoClose: false }), sink, { signal });
    if (!sameValue(before, fileVersion(await handle.stat())) || !sameValue(before, fileVersion(await ordinary(file)))) {
      fail('SOURCE_CHANGED', '读取期间文件发生变化：' + file);
    }
    return { bytes, sha256: hash.digest('hex'), version: before };
  } finally { await handle.close(); }
}

export async function scanTree(root, signal) {
  const directories = [], files = [];
  const visit = async (directory, relative) => {
    signal?.throwIfAborted();
    const stat = await ordinary(directory, true);
    const names = (await fs.readdir(directory)).sort();
    directories.push({ relative, identity: statIdentity(stat), mtimeMs: stat.mtimeMs, atimeMs: stat.atimeMs, names });
    for (const name of names) {
      const file = child(directory, name), rel = relative ? relative + '/' + name : name;
      const current = await fs.lstat(file);
      if (current.isDirectory() && !current.isSymbolicLink()) await visit(file, rel);
      else files.push({ relative: rel, ...await hashFile(file, signal) });
    }
    if (!sameValue(statIdentity(await ordinary(directory, true)), statIdentity(stat)) ||
        !sameValue((await fs.readdir(directory)).sort(), names)) fail('SOURCE_CHANGED', '读取期间目录发生变化：' + directory);
  };
  await visit(root, '');
  return { directories, files };
}

export function treeContent(tree) {
  return { directories: tree.directories.map(item => item.relative),
    files: tree.files.map(({ relative, bytes, sha256 }) => ({ relative, bytes, sha256 })) };
}

export async function copyTree(source, target, tree, { signal, onBytes, onFile } = {}) {
  for (const directory of tree.directories) await fs.mkdir(path.join(target, directory.relative), { recursive: true });
  for (const file of tree.files) {
    signal?.throwIfAborted();
    const sourceFile = path.join(source, file.relative), destination = path.join(target, file.relative);
    const handle = await fs.open(sourceFile, 'r');
    try {
      if (!sameValue(file.version, fileVersion(await handle.stat())) ||
          !sameValue(file.version, fileVersion(await ordinary(sourceFile)))) fail('SOURCE_CHANGED', '复制前文件变化：' + sourceFile);
      const hash = crypto.createHash('sha256');
      const counter = new Transform({ transform(chunk, encoding, callback) {
        hash.update(chunk); onBytes?.(chunk.length, file.relative); callback(null, chunk);
      } });
      await pipeline(createReadStream(sourceFile, { fd: handle.fd, autoClose: false }), counter,
        createWriteStream(destination, { flags: 'wx', flush: true }), { signal });
      if (hash.digest('hex') !== file.sha256 || !sameValue(file.version, fileVersion(await handle.stat())) ||
          !sameValue(file.version, fileVersion(await ordinary(sourceFile)))) fail('SOURCE_CHANGED', '复制期间文件变化：' + sourceFile);
      await fs.utimes(destination, file.version.mtimeMs / 1000, file.version.mtimeMs / 1000);
    } finally { await handle.close(); }
    await onFile?.({ ...file, source: sourceFile, target: destination });
  }
  for (const directory of [...tree.directories].reverse()) {
    await fs.utimes(path.join(target, directory.relative), directory.atimeMs / 1000, directory.mtimeMs / 1000);
  }
}

export async function publishDirectory(source, destination) {
  const worker = spawn('pwsh.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', publishHelper],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let output = '', errors = '';
  worker.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
  worker.stderr.setEncoding('utf8').on('data', chunk => { errors += chunk; });
  worker.stdin.on('error', () => {});
  worker.stdin.end(JSON.stringify({ source, destination, kind: 'directory' }));
  const code = await new Promise((resolve, reject) => { worker.once('error', reject); worker.once('exit', resolve); });
  let result;
  try { result = JSON.parse(output.replace(/^\uFEFF/, '')); } catch {}
  if (code !== 0 || !result?.ok) fail('TRANSFER_PUBLISH_FAILED', '导入目录发布失败', { path: destination, reason: result?.message || errors.trim() });
}

export function pathsOverlap(left, right) {
  const a = pathKey(left), b = pathKey(right);
  return [path.relative(a, b), path.relative(b, a)].some(relative =>
    relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)));
}
