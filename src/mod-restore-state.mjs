import fs from 'node:fs';
import path from 'node:path';
import { fail } from './errors.mjs';
import { validUuid } from './text.mjs';
import { assertPluginsSettled } from './plugin-state.mjs';

export const restoreRoot = dataDir => path.join(dataDir, 'mod-restores');
export const restoreLock = dataDir => path.join(dataDir, '.mod-restore.lock');
export function pendingRestores(dataDir) {
  const root = restoreRoot(dataDir);
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory() && validUuid(entry.name) &&
    fs.existsSync(path.join(root, entry.name, 'pending'))).map(entry => entry.name).sort();
}
export function assertRestoreSettled(dataDir) {
  assertPluginsSettled(dataDir);
  if (fs.existsSync(restoreLock(dataDir)) || pendingRestores(dataDir).length) {
    fail('MOD_RESTORE_PENDING', 'MOD 还原进行中或存在中断记录，请先核对并处理，未开始新的写入');
  }
}
