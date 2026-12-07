import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fail } from './errors.mjs';
import { sourceConfig, bindSource, sameSource, pathKey } from './source.mjs';
import { hash } from './mo2.mjs';
import { validUuid } from './text.mjs';
import { assertDataOutsideSource, readMaybe, writeFlushed, renameReplacing, atomicJson } from './app-data.mjs';
import { ModRestoreManager } from './mod-restore.mjs';
import { pendingRestores, restoreLock, assertRestoreSettled } from './mod-restore-state.mjs';
import { ownerAlive } from './identity-journal.mjs';
import { pendingPluginTransactions } from './plugin-state.mjs';
import { assertImportsSettled } from './transfer-import-state.mjs';
export { pendingPluginTransactions } from './plugin-state.mjs';

const names = ['plugins.txt', 'loadorder.txt', 'lockedorder.txt'];
const root = dataDir => path.join(dataDir, 'plugin-restores');
const equal = (a, b) => a === null ? b === null : b !== null && a.equals(b);
const digest = bytes => bytes === null ? null : hash(bytes);
const roots = config => [config.instanceDir, config.profileDir, config.modsDir, config.profilesDir];
function fastDirectory(dir) {
  const st = fs.lstatSync(dir, { bigint: true });
  if (!st.isDirectory() || st.isSymbolicLink()) fail('SOURCE_CHANGED', '来源或记录目录被链接替换');
  return { path: pathKey(fs.realpathSync.native(dir)), dev: String(st.dev), ino: String(st.ino), birth: String(st.birthtimeNs) };
}

/** A durable three-file transaction. Construction and pending() never write MO2 files. */
export class PluginTransaction {
  constructor(dataDir, hooks = {}) {
    this.dataDir = path.resolve(dataDir); this.hooks = hooks;
    this.lock = new ModRestoreManager(this.dataDir);
  }
  pending() { return { pending: pendingPluginTransactions(this.dataDir), locked: fs.existsSync(restoreLock(this.dataDir)), automaticWrites: false }; }
  runDir(id) {
    if (!validUuid(id)) fail('PLUGIN_TRANSACTION_INVALID', '插件任务 ID 无效');
    const dir = path.join(root(this.dataDir), id);
    for (const candidate of [root(this.dataDir), dir]) if (fs.existsSync(candidate)) fastDirectory(candidate);
    return dir;
  }
  safeData(config) {
    for (const candidate of [this.dataDir, root(this.dataDir), restoreLock(this.dataDir)]) assertDataOutsideSource(candidate, config);
  }
  save(record) { atomicJson(path.join(this.runDir(record.id), 'record.json'), { record, checksum: hash(Buffer.from(JSON.stringify(record))) }); }
  settle(record) {
    this.save(record);
    const marker = path.join(this.runDir(record.id), 'pending');
    if (fs.existsSync(marker)) fs.unlinkSync(marker);
  }
  verifySource(record) {
    const config = sourceConfig(record.config); this.safeData(config);
    if (roots(config).some((dir, i) => JSON.stringify(fastDirectory(dir)) !== JSON.stringify(record.fastRoots[i]))) {
      fail('SOURCE_CHANGED', '来源目录实体已替换，保留插件任务');
    }
    if (digest(readMaybe(path.join(config.instanceDir, 'ModOrganizer.ini'))) !== record.instanceConfigHash ||
        digest(readMaybe(path.join(config.profileDir, 'modlist.txt'))) !== record.modlistHash) {
      fail('SOURCE_CHANGED', '实例配置或 MOD 列表已变化，保留插件任务');
    }
    return config;
  }
  verifyGroup(record, expected, beforeWrite) {
    if (beforeWrite) {
      const result = beforeWrite();
      if (result && typeof result.then === 'function') fail('INVALID_ARGUMENT', 'beforeWrite 必须是同步校验函数');
    }
    this.verifySource(record);
    for (const item of record.files) {
      if (!equal(readMaybe(path.join(record.config.profileDir, item.name)), expected.get(item.name))) {
        fail('PLUGIN_RECOVERY_REQUIRED', '插件文件存在外部修改：' + item.name);
      }
    }
  }
  temporary(record, name) { return path.join(record.config.profileDir, '.elderecho-plugin-' + record.id + '-' + name + '.tmp'); }
  clearTemporary(record) {
    // Validate the whole set first; unknown temporary bytes are never removed.
    const known = [];
    for (const item of record.files) {
      const file = this.temporary(record, item.name), bytes = readMaybe(file);
      if (bytes === null) continue;
      if (![item.beforeHash, item.afterHash].includes(hash(bytes))) fail('PLUGIN_RECOVERY_REQUIRED', '任务临时文件内容未知');
      known.push(file);
    }
    for (const file of known) fs.unlinkSync(file);
  }
  load(id) {
    let envelope;
    try { envelope = JSON.parse(fs.readFileSync(path.join(this.runDir(id), 'record.json'), 'utf8')); }
    catch { fail('PLUGIN_RECOVERY_REQUIRED', '插件任务记录无法读取'); }
    const record = envelope?.record;
    if (record?.id !== id || record.version !== 1 || !['prepared', 'committed', 'rolled-back'].includes(record.phase) ||
        hash(Buffer.from(JSON.stringify(record))) !== envelope.checksum || !Array.isArray(record.fastRoots) || record.fastRoots.length !== 4 ||
        !Array.isArray(record.files) || !record.files.length || record.files.length > 3 ||
        record.files.some((item, i) => !names.includes(item.name) || (i && names.indexOf(record.files[i - 1].name) >= names.indexOf(item.name)) ||
          !(item.beforeHash === null || /^[a-f0-9]{64}$/.test(item.beforeHash)) || !/^[a-f0-9]{64}$/.test(item.afterHash))) {
      fail('PLUGIN_RECOVERY_REQUIRED', '插件任务记录完整性校验失败');
    }
    const bytes = new Map();
    for (const item of record.files) {
      const pair = {};
      for (const side of ['before', 'after']) {
        const expected = item[side + 'Hash'];
        pair[side] = expected === null ? null : readMaybe(path.join(this.runDir(id), side + '-' + item.name + '.bin'));
        if (digest(pair[side]) !== expected) fail('PLUGIN_RECOVERY_REQUIRED', '插件原文备份损坏：' + item.name);
      }
      bytes.set(item.name, pair);
    }
    return { record, bytes };
  }
  async replace(record, item, bytes, expected, index, rollback, beforeWrite) {
    this.verifyGroup(record, expected, beforeWrite);
    const temporary = this.temporary(record, item.name);
    writeFlushed(temporary, bytes);
    await this.hooks.afterTemporary?.({ record, index, rollback });
    renameReplacing(temporary, path.join(record.config.profileDir, item.name), () => {
      this.verifyGroup(record, expected, beforeWrite);
      if (!equal(readMaybe(temporary), bytes)) fail('PLUGIN_RECOVERY_REQUIRED', '插件临时文件被外部修改，未发布');
    });
    expected.set(item.name, bytes);
    this.verifyGroup(record, expected);
  }
  async recoverRecord(id) {
    const { record, bytes } = this.load(id);
    this.verifySource(record);
    if (!sameSource(record.source, bindSource(sourceConfig(record.config)))) fail('SOURCE_CHANGED', '来源目录绑定已变化');
    const expected = new Map();
    // No rollback begins until every destination is known.
    for (const item of record.files) {
      const current = readMaybe(path.join(record.config.profileDir, item.name)), pair = bytes.get(item.name);
      if (!equal(current, pair.before) && !equal(current, pair.after)) fail('PLUGIN_RECOVERY_REQUIRED', '插件文件存在外部修改：' + item.name);
      if (record.phase === 'committed' && !equal(current, pair.after)) fail('PLUGIN_RECOVERY_REQUIRED', '已提交插件结果已被修改');
      expected.set(item.name, current);
    }
    this.clearTemporary(record);
    if (record.phase === 'committed') {
      this.verifyGroup(record, expected); this.settle(record);
      return { id, taskId: id, recovered: 'completed', backupPath: this.runDir(id) };
    }
    for (let index = record.files.length - 1; index >= 0; index--) {
      const item = record.files[index], pair = bytes.get(item.name);
      if (equal(expected.get(item.name), pair.before)) continue;
      if (pair.before === null) {
        this.verifyGroup(record, expected);
        fs.unlinkSync(path.join(record.config.profileDir, item.name)); expected.set(item.name, null);
      } else await this.replace(record, item, pair.before, expected, index, true);
    }
    this.verifyGroup(record, expected); record.phase = 'rolled-back'; this.settle(record);
    return { id, taskId: id, recovered: 'rolled-back', backupPath: this.runDir(id) };
  }
  async recover(id) {
    assertImportsSettled(this.dataDir);
    if (pendingRestores(this.dataDir).length) fail('MOD_RESTORE_PENDING', '须先处理 MOD 还原任务');
    const ids = pendingPluginTransactions(this.dataDir);
    if (id && !ids.includes(id)) fail('PLUGIN_TRANSACTION_INVALID', '没有该待处理插件任务');
    const selected = id ? [id] : ids;
    const old = this.lock.readLock();
    if (!selected.length && old?.purpose !== 'plugin-recovery') return { pending: [], recovered: [], errors: [] };
    if (old) {
      if (ownerAlive(old) || (old.purpose !== 'plugin-recovery' && !ids.includes(old.id))) {
        fail('MOD_RESTORE_BUSY', '写入入口被其他任务占用');
      }
      fs.unlinkSync(restoreLock(this.dataDir));
    }
    if (!selected.length) return { pending: [], recovered: [], errors: [] };
    const lockId = crypto.randomUUID(); this.lock.acquire(lockId, true, 'plugin-recovery');
    const recovered = [], errors = [];
    try {
      if (pendingRestores(this.dataDir).length) fail('MOD_RESTORE_PENDING', '须先处理 MOD 还原任务');
      for (const item of selected) {
        try { recovered.push(await this.recoverRecord(item)); }
        catch (error) { errors.push({ id: item, code: error.code || 'PLUGIN_RECOVERY_REQUIRED', message: error.message }); }
      }
    } finally { this.lock.release(lockId); }
    return { pending: pendingPluginTransactions(this.dataDir), recovered, errors };
  }
  async execute(input, sourceBinding, changes, { beforeWrite } = {}) {
    if (!Array.isArray(changes) || !changes.length || changes.length > 3 || changes.some(item => !names.includes(item.name) ||
        !(item.before === null || Buffer.isBuffer(item.before)) || !Buffer.isBuffer(item.after)) ||
        new Set(changes.map(item => item.name)).size !== changes.length || (beforeWrite !== undefined && typeof beforeWrite !== 'function')) {
      fail('INVALID_ARGUMENT', '插件写入必须提供三种允许文件的唯一字节变更');
    }
    assertRestoreSettled(this.dataDir);
    if (pendingPluginTransactions(this.dataDir).length) fail('PLUGIN_RESTORE_PENDING', '插件任务尚待恢复');
    const config = sourceConfig(input); this.safeData(config);
    const id = crypto.randomUUID(); this.lock.acquire(id);
    let journalReady = false;
    try {
      if (pendingRestores(this.dataDir).length || pendingPluginTransactions(this.dataDir).length) fail('PLUGIN_RESTORE_PENDING', '有待处理写入任务');
      const native = bindSource(config);
      if (!sameSource(sourceBinding, native)) fail('SOURCE_MISMATCH', '插件写入来源与备份绑定不符');
      // Own copies keep caller mutation across asynchronous hooks out of the transaction.
      const ordered = changes.map(item => ({ name: item.name, before: item.before === null ? null : Buffer.from(item.before), after: Buffer.from(item.after) }))
        .sort((a, b) => names.indexOf(a.name) - names.indexOf(b.name));
      const record = { version: 1, id, config, source: native, fastRoots: roots(config).map(fastDirectory), phase: 'prepared',
        createdAt: new Date().toISOString(), instanceConfigHash: digest(readMaybe(path.join(config.instanceDir, 'ModOrganizer.ini'))),
        modlistHash: digest(readMaybe(path.join(config.profileDir, 'modlist.txt'))),
        files: ordered.map(item => ({ name: item.name, beforeHash: digest(item.before), afterHash: hash(item.after) })) };
      const expected = new Map(ordered.map(item => [item.name, item.before]));
      this.verifyGroup(record, expected, beforeWrite);
      const dir = this.runDir(id); fs.mkdirSync(dir, { recursive: true });
      for (const item of ordered) {
        if (item.before !== null) writeFlushed(path.join(dir, 'before-' + item.name + '.bin'), item.before);
        writeFlushed(path.join(dir, 'after-' + item.name + '.bin'), item.after);
      }
      this.save(record); writeFlushed(path.join(dir, 'pending'), Buffer.from(id)); journalReady = true;
      for (let index = 0; index < ordered.length; index++) {
        const item = ordered[index];
        await this.replace(record, item, item.after, expected, index, false, beforeWrite);
        await this.hooks.afterFile?.({ record, index });
      }
      this.verifyGroup(record, expected, beforeWrite);
      record.phase = 'committed'; this.save(record);
      await this.hooks.afterCommit?.({ record });
      this.settle(record);
      return { ok: true, id, taskId: id, changedFiles: ordered.filter(item => !equal(item.before, item.after)).map(item => item.name), backupPath: dir };
    } catch (error) {
      error.taskId = id; error.backupPath = journalReady ? this.runDir(id) : undefined;
      if (journalReady) {
        try { error.recovery = await this.recoverRecord(id); }
        catch (recoveryError) { error.recoveryError = { code: recoveryError.code || 'PLUGIN_RECOVERY_REQUIRED', message: recoveryError.message }; }
      }
      error.details = { ...(error.details && typeof error.details === 'object' ? error.details : {}),
        taskId: id, backupPath: error.backupPath, recovery: error.recovery, recoveryError: error.recoveryError };
      throw error;
    } finally { this.lock.release(id); }
  }
}
