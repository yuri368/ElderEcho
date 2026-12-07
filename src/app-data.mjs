import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { fail } from './errors.mjs';
import { pathKey } from './source.mjs';

export function defaultDataDir() {
  return path.resolve(fileURLToPath(new URL('../', import.meta.url)));
}

function resolvedFuture(input) {
  let parent = path.resolve(input), suffix = [];
  while (!fs.existsSync(parent)) {
    try {
      if (fs.lstatSync(parent).isSymbolicLink()) fail('DATA_DIR_INVALID', '应用数据路径包含悬空链接');
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const next = path.dirname(parent);
    if (next === parent) fail('DATA_DIR_INVALID', '找不到应用数据目录的父路径');
    suffix.unshift(path.basename(parent)); parent = next;
  }
  return path.join(fs.realpathSync.native(parent), ...suffix);
}

export function assertDataOutsideSource(dataDir, config) {
  const target = pathKey(resolvedFuture(dataDir));
  for (const dir of [config.instanceDir, config.modsDir, config.profilesDir, config.profileDir]) {
    const source = pathKey(dir);
    if (target === source || target.startsWith(source + path.sep)) {
      fail('DATA_DIR_INSIDE_SOURCE', '应用数据目录不能位于受读的 MO2 来源目录内');
    }
  }
}

export function readMaybe(file) {
  try {
    if (fs.lstatSync(file).isSymbolicLink()) fail('META_LINK_UNSUPPORTED', '不支持写入链接文件：' + file);
    return fs.readFileSync(file);
  } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

export function writeFlushed(file, bytes, flag = 'wx') {
  const fd = fs.openSync(file, flag);
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

const wait = new Int32Array(new SharedArrayBuffer(4));
export function renameReplacing(temporary, destination, beforeAttempt = () => {}) {
  const delays = [20, 40, 80, 160, 320, 320];
  for (let attempt = 0; ; attempt++) {
    beforeAttempt();
    try { fs.renameSync(temporary, destination); return; }
    catch (error) {
      if (process.platform !== 'win32' || !['EACCES', 'EPERM', 'EBUSY'].includes(error.code) || attempt >= delays.length) throw error;
      Atomics.wait(wait, 0, 0, delays[attempt]);
    }
  }
}

export function atomicJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = file + '.tmp-' + crypto.randomUUID();
  try { writeFlushed(temporary, Buffer.from(JSON.stringify(value, null, 2) + '\n')); renameReplacing(temporary, file); }
  finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
}
