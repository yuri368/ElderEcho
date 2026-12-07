import fs from 'node:fs';
import path from 'node:path';
import { fail } from './errors.mjs';
import { validUuid } from './text.mjs';
import { renameReplacing, writeFlushed } from './app-data.mjs';
import { assertRestoreSettled } from './mod-restore-state.mjs';

export const journalRoot = dataDir => path.join(dataDir, 'pending-identities');
export const lockPath = dataDir => path.join(dataDir, '.identity.lock');
const retiredPrefix = '.identity-cleanup-';

export function pendingIds(dataDir) {
  const root = journalRoot(dataDir);
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory() && validUuid(entry.name))
    .map(entry => entry.name);
}

export function assertIdentitySettled(dataDir) {
  assertRestoreSettled(dataDir);
  if (fs.existsSync(lockPath(dataDir)) || pendingIds(dataDir).length) {
    fail('IDENTITY_PENDING', '身份操作尚未完成，须先处理恢复记录，不能创建备份或执行新的身份写入');
  }
}

export function readLock(dataDir) {
  if (!fs.existsSync(lockPath(dataDir))) return null;
  try {
    const value = JSON.parse(fs.readFileSync(lockPath(dataDir), 'utf8'));
    if (!Number.isInteger(value.pid) || value.pid < 1 || !validUuid(value.id)) throw new Error();
    return value;
  } catch { fail('RECOVERY_REQUIRED', '身份锁记录损坏，保留文件等待检查'); }
}

export function ownerAlive(lock) {
  try { process.kill(lock.pid, 0); return true; }
  catch (error) { return error.code !== 'ESRCH'; }
}

export function acquireLock(dataDir, id) {
  assertRestoreSettled(dataDir);
  fs.mkdirSync(dataDir, { recursive: true });
  try { writeFlushed(lockPath(dataDir), Buffer.from(JSON.stringify({ pid: process.pid, id }))); }
  catch (error) { if (error.code === 'EEXIST') fail('IDENTITY_BUSY', '另一个身份操作或未处理的中断记录占用了写入入口'); throw error; }
  // Separate process locks must also exclude each other after acquisition.
  try { assertRestoreSettled(dataDir); }
  catch (error) { releaseLock(dataDir, id); throw error; }
}

export function releaseLock(dataDir, id) {
  const value = readLock(dataDir);
  if (value?.id === id && value.pid === process.pid) fs.unlinkSync(lockPath(dataDir));
}

function removeRetiredJournal(directory) {
  // A retired directory has no pending writes. Retry its cleanup on the next launch.
  try {
    const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
    if (!stat?.isDirectory() || stat.isSymbolicLink()) return;
    for (const name of ['committed', 'record.json']) {
      const file = path.join(directory, name);
      if (fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) fs.unlinkSync(file);
    }
    fs.rmdirSync(directory);
  } catch { /* Keep any remaining files for the next cleanup. */ }
}

export function cleanupRetiredJournals(dataDir) {
  let names;
  try { names = fs.readdirSync(dataDir); }
  catch { return; }
  for (const name of names) {
    if (name.startsWith(retiredPrefix) && validUuid(name.slice(retiredPrefix.length))) {
      removeRetiredJournal(path.join(dataDir, name));
    }
  }
}

export function cleanupJournal(dataDir, id) {
  if (!validUuid(id)) fail('RECOVERY_REQUIRED', '恢复记录 ID 无效');
  const directory = path.join(journalRoot(dataDir), id);
  if (!fs.existsSync(directory)) return;
  const retired = path.join(dataDir, retiredPrefix + id);
  // Move the entire journal out of pending before discarding any evidence of commit.
  renameReplacing(directory, retired, () => {
    if (fs.lstatSync(retired, { throwIfNoEntry: false })) fail('RECOVERY_REQUIRED', '身份清理目录已存在');
  });
  removeRetiredJournal(retired);
}
