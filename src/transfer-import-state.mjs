import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { fail } from './errors.mjs';
import { validUuid } from './text.mjs';

export const importLockPath = dataDir => path.join(dataDir, '.transfer-import.lock');

export function importOwnerAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== 'ESRCH'; }
}

// A killed recovery process releases this OS lease while the durable locks stay.
export async function acquireImportRecoveryLease(dataDir) {
  const key = crypto.createHash('sha256').update(path.resolve(dataDir).toLowerCase()).digest('hex');
  const server = net.createServer(socket => socket.destroy());
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen('\\\\.\\pipe\\elderecho-import-recovery-' + key, resolve);
  }).catch(error => fail('TRANSFER_IMPORT_BUSY', '另一个恢复操作占用了导入入口', error.message));
  server.unref();
  return () => new Promise(resolve => server.close(resolve));
}

export function pendingImport(dataDir) {
  const file = importLockPath(dataDir);
  try {
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('导入锁不是普通文件');
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!validUuid(value.id) || !Number.isInteger(value.pid) || value.pid < 1) throw new Error('导入锁字段无效');
    return { ...value, pending: true, lockPath: file, message: '个人 MOD 导入正在执行或有中断记录，请核对记录目录' };
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    return { lockPath: file, error: error.message, recoveryRequired: true };
  }
}

export function assertImportsSettled(dataDir) {
  const pending = pendingImport(dataDir);
  if (pending) fail('TRANSFER_IMPORT_PENDING', '个人 MOD 导入进行中或留下中断锁，请先核对导入记录', pending);
}
