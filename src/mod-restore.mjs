import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ElderEchoError, fail } from './errors.mjs';
import { sourceConfig, bindSource, sameSource, readDirectoryIds, pathKey, child } from './source.mjs';
import { captureSource, hash } from './mo2.mjs';
import { validUuid, uuidMeta } from './text.mjs';
import { SnapshotStore } from './snapshots.mjs';
import { computeModLayout } from './mod-layout.mjs';
import { renderModLayout, validateRenderedLayout } from './mod-render.mjs';
import { assertDataOutsideSource, readMaybe, writeFlushed, renameReplacing, atomicJson } from './app-data.mjs';
import { assertIdentitySettled, lockPath, pendingIds, ownerAlive } from './identity-journal.mjs';
import { restoreRoot, restoreLock, pendingRestores, assertRestoreSettled } from './mod-restore-state.mjs';
import { planModNames, captureNameRestore, validateNameRestore, nameLocations, verifyNameProfiles, moveModNames, writeNameProfiles } from './mod-name-restore.mjs';
import { assertImportsSettled } from './transfer-import-state.mjs';

const equal = (a, b) => a === null ? b === null : b !== null && a.equals(b);
const roots = config => [config.instanceDir, config.profileDir, config.modsDir, config.profilesDir];
// Fast checks are used only after the native NTFS identifiers have been validated.
function fastDirectory(dir) {
  const st = fs.lstatSync(dir, { bigint: true });
  if (!st.isDirectory() || st.isSymbolicLink()) fail('SOURCE_CHANGED', '目标目录不再是原来的普通目录：' + dir);
  return { path: pathKey(fs.realpathSync.native(dir)), dev: String(st.dev), ino: String(st.ino), birth: String(st.birthtimeNs) };
}
const sameDirectory = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const entries = dir => fs.readdirSync(dir, { withFileTypes: true }).map(entry =>
  [entry.name, entry.isSymbolicLink() ? 'link' : entry.isDirectory() ? 'directory' : 'other']).sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);

export class ModRestoreManager {
  constructor(dataDir, { store = new SnapshotStore(dataDir), afterPlan, afterDirectory, beforeReplace, afterTemporary, afterReplace, afterCommit, afterNameMove, afterNameProfile } = {}) {
    this.dataDir = path.resolve(dataDir); this.store = store;
    Object.assign(this, { afterPlan, afterDirectory, beforeReplace, afterTemporary, afterReplace, afterCommit, afterNameMove, afterNameProfile });
  }
  runDir(id) {
    if (!validUuid(id)) fail('RESTORE_ID_INVALID', '还原任务 ID 无效');
    return path.join(restoreRoot(this.dataDir), id);
  }
  save(record) {
    atomicJson(path.join(this.runDir(record.id), 'record.json'),
      { record, checksum: hash(Buffer.from(JSON.stringify(record))) });
  }
  safeData(config) {
    for (const target of [this.dataDir, restoreRoot(this.dataDir), restoreLock(this.dataDir)]) assertDataOutsideSource(target, config);
  }
  readLock() {
    if (!fs.existsSync(restoreLock(this.dataDir))) return null;
    let lock;
    try { lock = JSON.parse(fs.readFileSync(restoreLock(this.dataDir), 'utf8')); }
    catch { fail('RESTORE_RECOVERY_REQUIRED', 'MOD 还原锁损坏，请保留记录检查'); }
    if (!Number.isInteger(lock?.pid) || lock.pid < 1 || !validUuid(lock.id)) fail('RESTORE_RECOVERY_REQUIRED', 'MOD 还原锁无效');
    return lock;
  }
  acquire(id, recovery = false, purpose) {
    assertImportsSettled(this.dataDir);
    if (!recovery) assertIdentitySettled(this.dataDir);
    else if (fs.existsSync(lockPath(this.dataDir)) || pendingIds(this.dataDir).length) fail('IDENTITY_PENDING', '身份操作未完成，不能恢复 MOD 任务');
    fs.mkdirSync(this.dataDir, { recursive: true });
    try { writeFlushed(restoreLock(this.dataDir), Buffer.from(JSON.stringify({ id, pid: process.pid, purpose }))); }
    catch (error) { if (error.code === 'EEXIST') fail('MOD_RESTORE_BUSY', '已有 MOD 还原占用写入入口'); throw error; }
    try { assertImportsSettled(this.dataDir); }
    catch (error) { this.release(id); throw error; }
    if (fs.existsSync(lockPath(this.dataDir)) || pendingIds(this.dataDir).length) {
      this.release(id); fail('IDENTITY_PENDING', '身份操作同时占用了写入入口');
    }
  }
  release(id) {
    const lock = this.readLock();
    if (lock?.id === id && lock.pid === process.pid) fs.unlinkSync(restoreLock(this.dataDir));
  }
  pending() { return { pending: pendingRestores(this.dataDir), locked: fs.existsSync(restoreLock(this.dataDir)), automaticWrites: false }; }

  describe(input, snapshotId, options, context = {}) {
    const config = sourceConfig(input); this.safeData(config);
    const snapshot = this.store.read(snapshotId, config), capture = captureSource(config), state = capture.result;
    if (!sameSource(snapshot.source, state.source)) fail('SOURCE_MISMATCH', '只能还原备份创建时的同一 MO2 实例及 Profile');
    if (state.game !== 'Skyrim Special Edition') fail('GAME_ADAPTER_UNSUPPORTED', '当前实例的游戏适配器已改变，未执行 MOD 还原');
    const occupied = entries(config.modsDir);
    const layout = computeModLayout(snapshot, state, { ...options, occupiedNames: occupied.map(item => item[0]) });
    const moves = options.nameStrategy === 'historical' ? planModNames(snapshot, layout, occupied) : [];
    const before = readMaybe(path.join(config.profileDir, 'modlist.txt'));
    if (!equal(before, capture.rawFiles['modlist.txt'])) fail('SOURCE_CHANGED', '生成布局时 MOD 列表变化');
    const after = renderModLayout(before, layout, { preserveCurrentNames: options.nameStrategy !== 'historical' });
    const inventory = state.inventory.filter(mod => mod.role === 'mod');
    const metadata = inventory.map(mod => {
      const file = path.join(child(config.modsDir, mod.name), 'meta.ini'), bytes = readMaybe(file), meta = uuidMeta(bytes);
      if (meta.uuid !== mod.uuid || (mod.identity !== 'duplicate' && meta.identity !== mod.identity)) fail('SOURCE_CHANGED', '生成布局时 MOD 身份变化');
      return { name: mod.name, digest: bytes === null ? null : hash(bytes) };
    });
    const dirs = state.inventory.filter(mod => ['mod', 'separator'].includes(mod.role)).map(mod => child(config.modsDir, mod.name));
    const native = readDirectoryIds([...roots(config), ...dirs]);
    if (!sameSource(state.source, Object.fromEntries(['instance', 'profile', 'mods', 'profiles'].map((key, i) => [key, native[i]])))) {
      fail('SOURCE_CHANGED', '生成布局时来源目录实体变化');
    }
    const record = { version: 1, id: crypto.randomUUID(), snapshotId, config, source: state.source, options,
      phase: 'prepared', createdAt: new Date().toISOString(), layout,
      fastRoots: roots(config).map(fastDirectory), directories: dirs.map(dir => ({ name: path.basename(dir), identity: fastDirectory(dir) })),
      occupied, metadata, created: [], beforeHash: hash(before), afterHash: hash(after),
      instanceConfigHash: hash(fs.readFileSync(path.join(config.instanceDir, 'ModOrganizer.ini'))) };
    if (moves.length) {
      record.version = 2;
      record.nameRestore = captureNameRestore(config, moves, record.id, record.directories, metadata);
      verifyNameProfiles(record, 'before');
    }
    if (context.withPlugins) {
      context.preflight?.(snapshot, state, layout, capture.rawFiles);
      record.pluginGuard = Object.fromEntries(['plugins.txt', 'loadorder.txt', 'lockedorder.txt'].map(name =>
        [name, capture.rawFiles[name] === null ? null : hash(capture.rawFiles[name])]));
      context.onBaseline?.(capture.rawFiles, state);
    }
    capture.verify();
    return { record, before, after };
  }
  verifySource(record) {
    const config = sourceConfig(record.config); this.safeData(config);
    const locations = nameLocations(record);
    if (roots(config).some((dir, i) => !sameDirectory(fastDirectory(dir), record.fastRoots[i])) ||
      record.directories.some(entry => {
        const name = locations.get(entry.name) || entry.name;
        return !sameDirectory(fastDirectory(child(config.modsDir, name)), { ...entry.identity, path: pathKey(child(config.modsDir, name)) });
      })) {
      fail('SOURCE_CHANGED', '来源或 MOD 目录实体已替换，未写入替代目录');
    }
    return config;
  }
  verifyDependencies(record, expected, guardPlugins = true) {
    const config = this.verifySource(record);
    const locations = nameLocations(record);
    verifyNameProfiles(record);
    for (const [name, expectedHash] of Object.entries(guardPlugins ? record.pluginGuard || {} : {})) {
      const bytes = readMaybe(path.join(config.profileDir, name));
      if ((bytes === null ? null : hash(bytes)) !== expectedHash) fail('SOURCE_CHANGED', 'MOD 阶段前插件基线变化，须重新计算');
    }
    if (hash(fs.readFileSync(path.join(config.instanceDir, 'ModOrganizer.ini'))) !== record.instanceConfigHash) fail('SOURCE_CHANGED', '实例配置已变化');
    if (!equal(readMaybe(path.join(config.profileDir, 'modlist.txt')), expected)) fail('SOURCE_CHANGED', 'MOD 列表已被外部修改');
    for (const meta of record.metadata) {
      const bytes = readMaybe(path.join(child(config.modsDir, locations.get(meta.name) || meta.name), 'meta.ini'));
      if ((bytes === null ? null : hash(bytes)) !== meta.digest) fail('SOURCE_CHANGED', 'MOD 身份已被外部修改：' + meta.name);
    }
    const expectedEntries = [...record.occupied.map(([name, type]) => [locations.get(name) || name, type]), ...record.created.filter(item => item.identity).map(item => [item.name, 'directory'])]
      .sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
    if (JSON.stringify(entries(config.modsDir)) !== JSON.stringify(expectedEntries)) fail('SOURCE_CHANGED', 'MOD 根目录对象已变化');
    for (const item of record.created.filter(item => item.identity)) {
      if (!sameDirectory(fastDirectory(child(config.modsDir, item.name)), item.identity)) fail('SOURCE_CHANGED', '新建分隔符目录被替换');
    }
  }
  apply(record, bytes, expected, fullCheck = true) {
    const file = path.join(record.config.profileDir, 'modlist.txt');
    const temporary = path.join(record.config.profileDir, '.elderecho-mod-restore-' + record.id + '.tmp');
    const verify = () => {
      if (fullCheck) this.verifyDependencies(record, expected);
      else {
        this.verifySource(record);
        if (!equal(readMaybe(file), expected)) fail('SOURCE_CHANGED', 'MOD 列表存在外部新改动，保留备份');
      }
    };
    let temporaryOwned = false;
    try {
      verify(); this.clearTemporary(record); writeFlushed(temporary, bytes); temporaryOwned = true;
      this.afterTemporary?.({ record, rollback: !fullCheck });
      renameReplacing(temporary, file, () => {
        verify();
        if (!equal(readMaybe(temporary), bytes)) fail('RESTORE_RECOVERY_REQUIRED', 'MOD 临时文件被外部修改，未发布');
      });
    } finally { if (temporaryOwned && equal(readMaybe(temporary), bytes)) fs.unlinkSync(temporary); }
    if (!equal(readMaybe(file), bytes)) fail('MOD_RESTORE_VERIFY_FAILED', 'MOD 列表写后字节核验失败');
  }
  clearTemporary(record) {
    const temporary = path.join(record.config.profileDir, '.elderecho-mod-restore-' + record.id + '.tmp');
    const bytes = readMaybe(temporary);
    if (bytes === null) return;
    if (![record.beforeHash, record.afterHash].includes(hash(bytes))) fail('RESTORE_RECOVERY_REQUIRED', '任务临时文件内容未知，保留供检查');
    fs.unlinkSync(temporary);
  }
  load(id) {
    let envelope;
    try { envelope = JSON.parse(fs.readFileSync(path.join(this.runDir(id), 'record.json'), 'utf8')); }
    catch { fail('RESTORE_RECOVERY_REQUIRED', '还原记录无法读取'); }
    const record = envelope?.record;
    if (record?.id !== id || ![1, 2].includes(record.version) || hash(Buffer.from(JSON.stringify(record))) !== envelope.checksum ||
        !Array.isArray(record.created) || !Array.isArray(record.directories) || !Array.isArray(record.fastRoots) || record.fastRoots.length !== 4) {
      fail('RESTORE_RECOVERY_REQUIRED', '还原记录完整性校验失败');
    }
    for (const name of [...record.created.map(item => item.name), ...record.directories.map(item => item.name)]) child(record.config.modsDir, name);
    if (record.version === 2 && !record.nameRestore) fail('RESTORE_RECOVERY_REQUIRED', '缺少 MOD 名称恢复记录');
    validateNameRestore(record);
    for (const [file, digest] of [['before-modlist.bin', record.beforeHash], ['after-modlist.bin', record.afterHash]]) {
      if (hash(fs.readFileSync(path.join(this.runDir(id), file))) !== digest) fail('RESTORE_RECOVERY_REQUIRED', '还原原文备份损坏');
    }
    return record;
  }
  settle(record) {
    this.save(record);
    const marker = path.join(this.runDir(record.id), 'pending');
    if (fs.existsSync(marker)) fs.unlinkSync(marker);
  }
  async recoverRecord(record) {
    // The in-process failure path must validate the same durable backups as an explicit recovery.
    record = this.load(record.id);
    this.verifySource(record);
    const file = path.join(record.config.profileDir, 'modlist.txt');
    const before = fs.readFileSync(path.join(this.runDir(record.id), 'before-modlist.bin'));
    const after = fs.readFileSync(path.join(this.runDir(record.id), 'after-modlist.bin'));
    const current = readMaybe(file);
    if (!equal(current, before) && !equal(current, after)) fail('RESTORE_RECOVERY_REQUIRED', 'MOD 列表存在外部修改，原文备份已保留');
    this.clearTemporary(record);
    if (record.phase === 'committed') {
      if (!equal(current, after)) fail('RESTORE_RECOVERY_REQUIRED', '已提交结果又被外部修改，未覆盖');
      verifyNameProfiles(record, 'after');
      if (record.nameRestore?.moves.some(move => nameLocations(record).get(move.from) !== move.to)) fail('RESTORE_RECOVERY_REQUIRED', '已提交 MOD 名称发生变化');
      validateRenderedLayout(current, record.layout); this.settle(record);
      return { id: record.id, recovered: 'completed', backupPath: this.runDir(record.id) };
    }
    if (record.nameRestore) {
      const verify = () => this.verifyDependencies(record, current, false);
      verify();
      await moveModNames(record, 'from', verify);
      await writeNameProfiles(record, 'before', verify);
      verifyNameProfiles(record, 'before');
    }
    if (!equal(current, before)) this.apply(record, before, after, false);
    const retained = [];
    for (const item of [...record.created].reverse()) {
      const dir = child(record.config.modsDir, item.name);
      if (!fs.existsSync(dir)) continue;
      const st = fs.lstatSync(dir);
      if (!item.identity || !st.isDirectory() || st.isSymbolicLink() ||
          !sameDirectory(fastDirectory(dir), item.identity) || fs.readdirSync(dir).length) {
        retained.push(item.name); continue;
      }
      // rmdir removes only an empty directory whose original identity was checked.
      fs.rmdirSync(dir);
    }
    if (!equal(readMaybe(file), before)) fail('RESTORE_RECOVERY_REQUIRED', '回滚后 MOD 列表仍不符');
    record.phase = 'rolled-back'; record.retainedDirectories = retained; this.settle(record);
    return { id: record.id, recovered: 'rolled-back', retainedDirectories: retained, backupPath: this.runDir(record.id) };
  }
  async recover(id) {
    assertImportsSettled(this.dataDir);
    const old = this.readLock();
    if (old && ownerAlive(old)) fail('MOD_RESTORE_BUSY', 'MOD 还原仍在运行');
    if (old) fs.unlinkSync(restoreLock(this.dataDir));
    const ids = pendingRestores(this.dataDir);
    if (id && !ids.includes(id)) fail('RESTORE_ID_INVALID', '没有该待处理 MOD 还原任务');
    const selected = id ? [id] : ids, lockId = crypto.randomUUID();
    if (!selected.length) return { pending: [], recovered: [], errors: [] };
    this.acquire(lockId, true);
    const recovered = [], errors = [];
    try {
      for (const item of selected) {
        try { recovered.push(await this.recoverRecord(this.load(item))); }
        catch (error) { errors.push({ id: item, code: error.code || 'RESTORE_RECOVERY_REQUIRED', message: error.message }); }
      }
    } finally { this.release(lockId); }
    return { pending: pendingRestores(this.dataDir), recovered, errors };
  }
  async execute(input, snapshotId, options = {}, context = {}) {
    if (!options || typeof options !== 'object' || Array.isArray(options)) fail('INVALID_ARGUMENT', '还原选项必须为对象');
    if (options.restorePlugins !== undefined && options.restorePlugins !== false) fail('PLUGIN_RESTORE_NOT_READY', '附带插件还原待阶段 4 接入，未开始 MOD 写入');
    const chosen = { ...options }; delete chosen.restorePlugins;
    if (Object.keys(chosen).some(key => !['separatorStrategy', 'modStrategy', 'newModState', 'associations', 'nameStrategy'].includes(key))) {
      fail('INVALID_ARGUMENT', '包含未支持的 MOD 还原选项');
    }
    if (chosen.nameStrategy !== undefined && !['current', 'historical'].includes(chosen.nameStrategy)) fail('INVALID_ARGUMENT', 'MOD 名称策略无效');
    assertRestoreSettled(this.dataDir);
    const config = sourceConfig(input); this.safeData(config);
    const operationId = crypto.randomUUID(); this.acquire(operationId);
    let record, journalReady = false;
    try {
      let prepared;
      for (let attempt = 0; attempt < 2; attempt++) {
        prepared = this.describe(config, snapshotId, chosen, context);
        await this.afterPlan?.({ attempt, record: prepared.record });
        try { this.verifyDependencies(prepared.record, prepared.before); break; }
        catch (error) { if (error.code !== 'SOURCE_CHANGED' || attempt === 1) throw error; prepared = null; }
      }
      record = prepared.record;
      if (!record.nameRestore && !record.layout.createDirectories.length && prepared.before.equals(prepared.after)) {
        context.onPlanned?.(record, true);
        return { ok: true, modStage: 'already-matches', pluginStage: 'not-selected', missingMods: record.layout.missingMods,
          notes: record.layout.notes, refresh: '请在 MO2 手动刷新并核对；此结果仅代表磁盘配置' };
      }
      context.onPlanned?.(record, false);
      const dir = this.runDir(record.id); fs.mkdirSync(dir, { recursive: true });
      writeFlushed(path.join(dir, 'before-modlist.bin'), prepared.before);
      writeFlushed(path.join(dir, 'after-modlist.bin'), prepared.after);
      this.save(record); writeFlushed(path.join(dir, 'pending'), Buffer.alloc(0)); journalReady = true;
      this.verifyDependencies(record, prepared.before);
      if (record.nameRestore) {
        const verify = () => this.verifyDependencies(record, prepared.before);
        await moveModNames(record, 'to', verify, this.afterNameMove);
        await writeNameProfiles(record, 'after', verify, this.afterNameProfile);
      }
      for (const name of record.layout.createDirectories) {
        this.verifyDependencies(record, prepared.before);
        const target = child(config.modsDir, name);
        if (entries(config.modsDir).some(entry => entry[0].toLowerCase() === name.toLowerCase())) fail('SEPARATOR_NAME_CONFLICT', '新建分隔符名称已被占用：' + name);
        const entry = { name, identity: null }; record.created.push(entry); this.save(record);
        fs.mkdirSync(target); entry.identity = fastDirectory(target); this.save(record);
        await this.afterDirectory?.({ record, name });
      }
      await this.beforeReplace?.({ record });
      this.apply(record, prepared.after, prepared.before);
      await this.afterReplace?.({ record });
      this.verifyDependencies(record, prepared.after, false);
      verifyNameProfiles(record, 'after');
      validateRenderedLayout(readMaybe(path.join(config.profileDir, 'modlist.txt')), record.layout);
      if (!sameSource(record.source, bindSource(config))) fail('SOURCE_CHANGED', '写后来源实体改变');
      record.phase = 'committed'; this.save(record);
      await this.afterCommit?.({ record }); this.settle(record);
      return { ok: true, taskId: record.id, modStage: 'completed', pluginStage: 'not-selected', backupPath: dir,
        createdDirectories: record.created.map(item => item.name), missingMods: record.layout.missingMods, notes: record.layout.notes,
        renamedMods: record.nameRestore?.moves.map(({ from, to, uuid }) => ({ from, to, uuid })) || [],
        renamedProfiles: record.nameRestore?.profiles.filter(profile => profile.beforeHash !== profile.afterHash).map(profile => profile.name) || [],
        refresh: 'MOD 配置已写入磁盘并校验；请在 MO2 手动刷新并核对' };
    } catch (error) {
      if (!journalReady) throw error;
      let recovery;
      try { recovery = await this.recoverRecord(record); }
      catch (recoveryError) {
        throw new ElderEchoError('RESTORE_RECOVERY_REQUIRED', 'MOD 还原未完成，保留原文备份；外部改动未被覆盖',
          { cause: error.message, recovery: recoveryError.message, taskId: record.id, backupPath: this.runDir(record.id) });
      }
      throw new ElderEchoError('MOD_RESTORE_WRITE_FAILED', 'MOD 还原遇到错误，已核对并处理本阶段状态',
        { cause: error.message, recovery, pluginStage: 'not-started' });
    } finally { this.release(operationId); }
  }
}
