import fs from 'node:fs';
import path from 'node:path';
import { fail } from './errors.mjs';
import { validUuid } from './text.mjs';
import { assertImportsSettled } from './transfer-import-state.mjs';

export const pluginRoot = dataDir => path.join(dataDir, 'plugin-restores');
export function pendingPluginTransactions(dataDir) {
  const root = pluginRoot(dataDir);
  if (!fs.existsSync(root)) return [];
  if (fs.lstatSync(root).isSymbolicLink()) fail('PLUGIN_RECOVERY_REQUIRED', '插件任务目录被链接替换');
  return fs.readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory() && validUuid(entry.name) &&
    fs.existsSync(path.join(root, entry.name, 'pending'))).map(entry => entry.name).sort();
}
export function assertPluginsSettled(dataDir) {
  assertImportsSettled(dataDir);
  if (pendingPluginTransactions(dataDir).length) fail('PLUGIN_RESTORE_PENDING', '插件写入有中断记录，请先显式处理');
}
