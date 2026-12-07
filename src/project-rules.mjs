import { lstatSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fail } from './errors.mjs';
import { pathKey, readDirectoryIds } from './source.mjs';

const name = 'AGENTS.md', hash = data => crypto.createHash('sha256').update(data).digest('hex');
const bad = message => fail('TRANSFER_PROJECT_RULES', message);
function projectRoot(config) {
  if (!/^(ModOrganizer|MO2)$/i.test(path.basename(config.instanceDir))) return null;
  if (!lstatSync(path.join(config.instanceDir, 'portable.txt'), { throwIfNoEntry: false })?.isFile()) return null;
  const root = path.dirname(config.instanceDir);
  return root === path.parse(root).root ? null : root;
}
function rootId(root) {
  const [{ volumeSerial, fileId, creationTime }] = readDirectoryIds([root]);
  return [volumeSerial, fileId, creationTime].join(':');
}
async function statMaybe(file) {
  try { return await fs.lstat(file); } catch (err) { if (err.code !== 'ENOENT') throw err; return null; }
}
export async function exportRules(config) {
  const root = projectRoot(config);
  if (!root) return null;
  const file = path.join(root, name), stat = await statMaybe(file);
  if (!stat) return null;
  if (stat.isSymbolicLink() || !stat.isFile() || pathKey(await fs.realpath(file)) !== pathKey(file))
    bad('项目规则必须是整合包根目录中的普通 AGENTS.md 文件');
  return { file, stat, root, sourceId: rootId(root) };
}
export function validateRules(item) {
  if (item === undefined) return null;
  if (!item || item.path !== name || !Number.isSafeInteger(item.bytes) || item.bytes < 0 ||
      !/^[a-f0-9]{64}$/.test(item.sha256) || !/^[a-f0-9]{16}:[a-f0-9]{32}:\d+$/.test(item.sourceId))
    bad('项目规则清单无效');
  return item;
}
export async function rulePlan(config, item) {
  if (!item) return null;
  const root = projectRoot(config);
  if (!root) return { action: 'manual', message: '无法由目标 MO2 实例确定整合包根目录，AGENTS.md 保留在导出包中。' };
  const target = path.join(root, name), targetId = rootId(root);
  if (targetId === item.sourceId) return { action: 'source', message: '目标为原整合包，未回写 AGENTS.md。' };
  const stat = await statMaybe(target);
  if (!stat) return { action: 'create', root, targetId, message: '将新增项目规则：' + target };
  return { action: 'preserve', message: '已保留目标现有 AGENTS.md，不覆盖；导出包中的版本可供对照：' + target };
}
export async function ruleBytes(file, item) {
  const stat = await fs.lstat(file);
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size !== item.bytes ||
      pathKey(await fs.realpath(file)) !== pathKey(file)) bad('项目规则文件类型、路径或大小已变化');
  const bytes = await fs.readFile(file);
  if (hash(bytes) !== item.sha256) bad('项目规则 SHA-256 校验失败');
  return bytes;
}
// Publish after modlist commit. A durable verified receipt permits safe, idempotent recovery.
export async function installRules(config, receipt, recordDir) {
  if (!receipt || receipt.plan.action !== 'create') return;
  const item = validateRules(receipt.item), root = projectRoot(config);
  if (!root || rootId(root) !== receipt.plan.targetId || receipt.plan.targetId === item.sourceId)
    bad('目标整合包已改变；没有写入 AGENTS.md');
  const target = path.join(root, name), temp = path.join(root, '.elderecho-rules-' + path.basename(recordDir) + '.tmp');
  const bytes = await ruleBytes(path.join(recordDir, 'source-project-rules.bin'), item);
  if (!await statMaybe(target)) {
    if (!await statMaybe(temp)) {
      const h = await fs.open(temp, 'wx'); try { await h.writeFile(bytes); await h.sync(); } finally { await h.close(); }
    }
    await ruleBytes(temp, item);
    if (rootId(root) !== receipt.plan.targetId) bad('规则目标目录在提交前已改变');
    try { await fs.link(temp, target); } catch (err) { if (err.code !== 'EEXIST') throw err; }
  }
  let message = '项目规则已写入：' + target;
  try { await ruleBytes(target, item); } catch { message = '目标 AGENTS.md 已存在或发生变化，原样保留；请与包内版本对照。'; }
  if (await statMaybe(temp)) { await ruleBytes(temp, item); await fs.unlink(temp); }
  return message;
}
