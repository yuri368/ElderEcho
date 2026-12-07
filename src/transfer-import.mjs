import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { captureSource, parseModlist } from './mo2.mjs';
import { previewImport, readTransferPackage } from './transfer-preview.mjs';
import { sourceConfig, bindSource, sameSource, pathKey, child } from './source.mjs';
import { textBytes, validUuid } from './text.mjs';
import { fail } from './errors.mjs';
import { writeFlushed, renameReplacing, atomicJson, readMaybe, assertDataOutsideSource } from './app-data.mjs';
import { assertIdentitySettled, lockPath, pendingIds } from './identity-journal.mjs';
import { restoreLock, pendingRestores } from './mod-restore-state.mjs';
import { pendingPluginTransactions } from './plugin-state.mjs';
import { importLockPath, pendingImport, importOwnerAlive, acquireImportRecoveryLease } from './transfer-import-state.mjs';
import { UuidRegistry } from './uuid-registry.mjs';
import { ruleBytes, installRules } from './project-rules.mjs';
import { VisualImportTransaction } from './visual-config.mjs';
import { ordinary, digest, statIdentity, sameValue, scanTree, treeContent, copyTree, hashFile,
  publishDirectory, pathsOverlap } from './transfer-files.mjs';

const profileNames = ['modlist.txt', 'plugins.txt', 'loadorder.txt', 'lockedorder.txt'];
const clone = value => value === null ? null : structuredClone(value);
const equal = (left, right) => left === null ? right === null : right !== null && left.equals(right);
const roots = config => [config.instanceDir, config.modsDir, config.profilesDir, config.profileDir];
const modsLockPath = config => path.join(config.modsDir, '.elderecho-import.lock');
const importRecordPath = (config, id) => path.join(config.profileDir, 'ElderEcho', 'imports', id, 'record.json');
const preparationPath = (dataDir, id) => path.join(dataDir, '.transfer-import-preparing-' + id + '.json');
const statMaybe = file => fs.lstatSync(file, { throwIfNoEntry: false });
const rootIdentity = directory => {
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || pathKey(fs.realpathSync.native(directory)) !== pathKey(directory)) {
    fail('SOURCE_CHANGED', '目录实体或路径已改变：' + directory);
  }
  return statIdentity(stat);
};

// Inserting complete lines preserves every byte belonging to the previous list.
function mergeModlist(before, groups) {
  const format = textBytes(before), eol = format.text.match(/\r\n|\n|\r/)?.[0] || '\r\n';
  const lines = format.text.match(/[^\r\n]*(?:\r\n|\r|\n|$)/g).filter(Boolean);
  let index = 0;
  while (index < lines.length && (!lines[index].trim() || lines[index].trimStart().startsWith('#'))) index++;
  const head = lines.slice(0, index).join(''), tail = lines.slice(index).join('');
  const block = groups.flatMap(group => [...group.mods.map(mod => '-' + mod.importName), '-' + group.importName]).join(eol);
  if (!block) return before;
  const bridge = head && !/[\r\n]$/.test(head) ? eol : '';
  const after = format.encode(head + bridge + block + eol + tail);
  const inserted = parseModlist(format.encode(block + eol));
  if (inserted.tail.length || inserted.groups.length !== groups.length || inserted.groups.some((group, i) =>
    group.enabled || group.name !== groups[i].importName ||
    !sameValue(group.mods.map(mod => [mod.name, mod.enabled]), groups[i].mods.map(mod => [mod.importName, false])))) {
    fail('TRANSFER_LAYOUT_INVALID', '导入块的分组或禁用状态校验失败');
  }
  const parsed = parseModlist(after);
  if (parsed.groups.slice(0, groups.length).some((group, i) => group.name !== groups[i].importName || group.enabled ||
      !sameValue(group.mods.map(mod => [mod.name, mod.enabled]), groups[i].mods.map(mod => [mod.importName, false])))) {
    fail('TRANSFER_LAYOUT_INVALID', '合并后的导入分组校验失败');
  }
  return after;
}

async function secureSubdirectory(root, names) {
  const guards = [{ directory: root, identity: rootIdentity(root) }];
  let directory = root;
  for (const name of names) {
    directory = child(directory, name);
    try { await fsp.mkdir(directory); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    guards.push({ directory, identity: rootIdentity(directory) });
  }
  return guards;
}

function checkGuards(guards) {
  for (const guard of guards) if (!sameValue(rootIdentity(guard.directory), guard.identity)) {
    fail('SOURCE_CHANGED', '记录目录实体已被替换：' + guard.directory);
  }
}

function saveImportRecord(file, record, guards) {
  checkGuards(guards);
  atomicJson(file, { ...record, checksum: digest(Buffer.from(JSON.stringify(record))) });
}

function importLockBytes(config, id, pid, preparationChecksum) {
  return Buffer.from(JSON.stringify({ id, pid, modsDir: config.modsDir, recordPath: importRecordPath(config, id), preparationChecksum }));
}

function recoverPreparation(dataDir, pending) {
  const file = preparationPath(dataDir, pending.id), bytes = readMaybe(file);
  if (bytes === null) fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '导入记录缺失或无法读取，保留锁和所有目录', pending);
  const { checksum, ...record } = JSON.parse(bytes.toString('utf8'));
  if (record.version !== 1 || record.id !== pending.id || record.pid !== pending.pid ||
      checksum !== pending.preparationChecksum || checksum !== digest(Buffer.from(JSON.stringify(record)))) {
    fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '导入准备记录无法验证，保留现有锁');
  }
  const config = sourceConfig(record.config);
  assertDataOutsideSource(dataDir, config);
  if (pending.recordPath !== importRecordPath(config, record.id) ||
      !sameValue(roots(config).map(rootIdentity), record.rootIdentities)) {
    fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '导入准备期间目标来源实体或路径变化');
  }
  const stageName = '.elderecho-import-' + record.id;
  if (statMaybe(path.join(config.modsDir, stageName)) || statMaybe(path.join(config.profileDir, stageName + '.tmp'))) {
    fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '导入准备记录与目标暂存状态不符，保留现有内容');
  }
  const expected = importLockBytes(config, record.id, record.pid, checksum);
  const appLock = importLockPath(dataDir), modsLock = modsLockPath(config);
  const hasModsLock = Boolean(statMaybe(modsLock));
  if (!equal(readMaybe(appLock), expected) || (hasModsLock && !equal(readMaybe(modsLock), expected))) {
    fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '导入准备期间锁存在外部变化');
  }
  // Keep the application lock until the target lock has been released.
  if (hasModsLock) fs.unlinkSync(modsLock);
  fs.unlinkSync(appLock);
  return { id: record.id, recovered: 'rolled-back', committed: false };
}

function cleanupPreparation(file, lock) {
  // A read-only preparation record is disposable once its locks are released.
  try {
    const bytes = readMaybe(file);
    if (bytes === null) return;
    const { checksum, ...record } = JSON.parse(bytes.toString('utf8'));
    if (record.id === lock.id && checksum === lock.preparationChecksum &&
        checksum === digest(Buffer.from(JSON.stringify(record)))) fs.unlinkSync(file);
  } catch { /* A retained preparation record cannot authorize recovery without its matching lock. */ }
}

async function verifyImportStaging(record) {
  const root = record.staging.path;
  if (!record.staging.identity || !sameValue(rootIdentity(root), record.staging.identity)) {
    fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '无法证明暂存目录归属');
  }
  const directories = new Set(['']), files = new Map();
  for (const planned of record.planned) {
    child(root, planned.name);
    for (const relative of planned.content.directories) directories.add(planned.name + (relative ? '/' + relative : ''));
    for (const file of planned.content.files) files.set(planned.name + '/' + file.relative, { ...file, sourceName: planned.sourceName });
  }
  const content = treeContent(await scanTree(root));
  if (content.directories.some(relative => !directories.has(relative))) fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '暂存区出现未知目录');
  for (const file of content.files) {
    const expected = files.get(file.relative);
    if (!expected) fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '暂存区出现未知文件：' + file.relative);
    if (file.bytes === expected.bytes && file.sha256 === expected.sha256) continue;
    if (file.bytes >= expected.bytes || !expected.sourceName) fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '暂存文件存在外部修改：' + file.relative);
    // An interrupted stream may leave a prefix. Authenticate its full source first.
    let source = record.packageDir;
    await ordinary(source, true);
    const parts = ['mods', expected.sourceName, ...expected.relative.split('/')];
    for (let index = 0; index < parts.length; index++) {
      source = child(source, parts[index]); await ordinary(source, index < parts.length - 1);
    }
    const complete = await hashFile(source);
    if (complete.bytes !== expected.bytes || complete.sha256 !== expected.sha256) fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '半文件对应来源已变化');
    const sourceHandle = await fsp.open(source, 'r'), stagedHandle = await fsp.open(path.join(root, file.relative), 'r');
    try {
      const sourceBuffer = Buffer.alloc(65536), stagedBuffer = Buffer.alloc(65536);
      let position = 0;
      while (position < file.bytes) {
        const length = Math.min(sourceBuffer.length, file.bytes - position);
        const left = await sourceHandle.read(sourceBuffer, 0, length, position);
        const right = await stagedHandle.read(stagedBuffer, 0, length, position);
        if (left.bytesRead !== length || right.bytesRead !== length || !sourceBuffer.subarray(0, length).equals(stagedBuffer.subarray(0, length))) {
          fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '暂存半文件与已验证来源前缀不符');
        }
        position += length;
      }
    } finally { await sourceHandle.close(); await stagedHandle.close(); }
    const sourceAfter = await hashFile(source), stagedAfter = await hashFile(path.join(root, file.relative));
    if (!sameValue(complete.version, sourceAfter.version) || sourceAfter.sha256 !== expected.sha256 ||
        stagedAfter.bytes !== file.bytes || stagedAfter.sha256 !== file.sha256) fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '半文件校验期间内容变化');
  }
  if (!sameValue(rootIdentity(root), record.staging.identity) || !sameValue(treeContent(await scanTree(root)), content)) {
    fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '暂存区在校验期间变化');
  }
  return content;
}

export class TransferImportManager {
  #job = null;
  #run = null;
  #controller;
  #finished = new Map();
  #hooks;
  #registryFor;
  #recovering = false;

  constructor(dataDir, { registryFor, hooks = {} } = {}) {
    this.dataDir = path.resolve(dataDir);
    this.#hooks = hooks;
    this.#registryFor = registryFor || (() => new UuidRegistry(this.dataDir));
  }
  get busy() { return this.#recovering || this.#job?.busy === true; }
  status(id) {
    if (!id || id === this.#job?.id) return clone(this.#job);
    return clone(this.#finished.get(id) ?? null);
  }
  start({ source, packageDir, previewToken, visualConfig } = {}) {
    if (this.busy) fail('TRANSFER_IMPORT_BUSY', '已有个人 MOD 正在导入');
    this.#controller = new AbortController();
    this.#job = { id: crypto.randomUUID(), mode: 'import', state: 'preparing', busy: true, createdAt: new Date().toISOString(),
      source: clone(source ?? {}), packageDir: packageDir ?? '', destination: '', previewToken,
      visualConfigOptions: clone(visualConfig ?? null), visualConfig: null,
      recordPath: null, committed: false, counts: { mods: 0, groups: 0 },
      currentFile: null, filesDone: 0, totalFiles: 0, bytesDone: 0, totalBytes: 0, verifiedFiles: 0,
      warnings: [], residualPaths: [], message: '正在准备导入' };
    this.#run = new Promise(resolve => setImmediate(resolve)).then(() => this.#execute());
    return this.status();
  }
  cancel(id) {
    if (!id) return null;
    if (id !== this.#job?.id) return this.status(id);
    if (this.busy && this.#job.state !== 'publishing') {
      this.#controller.abort(); this.#job.message = '正在取消导入并清理暂存文件';
    }
    return this.status(id);
  }
  async wait(id) {
    if (!id) return null;
    if (id !== this.#job?.id) return this.status(id);
    await this.#run;
    return this.status(id);
  }

  async recover(id) {
    if (this.busy) fail('TRANSFER_IMPORT_BUSY', '导入或恢复任务仍在运行');
    this.#recovering = true;
    let releaseLease, pending, record;
    const recovered = [], errors = [];
    try {
      releaseLease = await acquireImportRecoveryLease(this.dataDir);
      pending = pendingImport(this.dataDir);
      if (!pending) return { pending: null, recovered, errors };
      if (pending.error || !pending.id || (id && id !== pending.id)) fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '导入锁损坏或任务 ID 不匹配', pending);
      const ownTerminal = pending.pid === process.pid && this.status(pending.id)?.busy === false;
      if (importOwnerAlive(pending.pid) && !ownTerminal) fail('TRANSFER_IMPORT_BUSY', '导入任务所属进程仍存活，未接管锁', pending);
      if (typeof pending.recordPath !== 'string') fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '旧导入锁缺少恢复记录路径', pending);
      let formalRecord, envelope;
      try {
        formalRecord = readMaybe(pending.recordPath);
        if (formalRecord !== null) envelope = JSON.parse(formalRecord.toString('utf8'));
      } catch { fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '导入记录缺失或无法读取，保留锁和所有目录', pending); }
      if (formalRecord === null && pending.preparationChecksum) {
        recovered.push(recoverPreparation(this.dataDir, pending));
        cleanupPreparation(preparationPath(this.dataDir, pending.id), pending);
        return { pending: null, recovered, errors };
      }
      if (formalRecord === null) fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '导入记录缺失或无法读取，保留锁和所有目录', pending);
      const { checksum, ...saved } = envelope || {};
      if (saved.version !== 2 || saved.id !== pending.id || checksum !== digest(Buffer.from(JSON.stringify(saved))) ||
          !Array.isArray(saved.planned) || !Array.isArray(saved.locks) || !Array.isArray(saved.originalEntries)) {
        fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '导入记录版本或完整性无法确认，保留原有内容', pending);
      }
      record = saved;
      const config = sourceConfig(record.config), recordDir = path.join(config.profileDir, 'ElderEcho', 'imports', record.id);
      const recordPath = path.join(recordDir, 'record.json'), stagePath = path.join(config.modsDir, '.elderecho-import-' + record.id);
      if (pathKey(recordPath) !== pathKey(pending.recordPath) || record.staging?.path !== stagePath ||
          !sameValue(record.guards?.map(item => item.directory), [config.profileDir, path.dirname(path.dirname(recordDir)), path.dirname(recordDir), recordDir]) ||
          !sameValue(record.locks.map(item => item.file), [importLockPath(this.dataDir), modsLockPath(config)])) {
        fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '导入记录路径与目标来源不匹配');
      }
      assertDataOutsideSource(this.dataDir, config);
      const checkLocks = () => {
        for (const lock of record.locks) {
          const stat = statMaybe(lock.file);
          if (!stat && record.releaseIntent) continue;
          const bytes = stat ? readMaybe(lock.file) : null;
          if (!stat || stat.isSymbolicLink() || !stat.isFile() || !sameValue(statIdentity(stat), lock.identity) ||
              !equal(bytes, Buffer.from(lock.bytes, 'base64'))) fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '导入锁存在外部变化：' + lock.file);
          const owner = JSON.parse(bytes.toString('utf8'));
          if (owner.id !== record.id || owner.pid !== pending.pid) fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '导入锁已属于其他任务');
        }
      };
      const before = readMaybe(path.join(recordDir, 'before-modlist.txt'));
      const after = readMaybe(path.join(recordDir, 'after-modlist.txt'));
      if (before === null || after === null || digest(before) !== record.beforeHash || digest(after) !== record.afterHash) {
        fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '导入前后 modlist 原文副本无法验证');
      }
      const current = readMaybe(path.join(config.profileDir, 'modlist.txt'));
      if (!equal(current, before) && !equal(current, after)) fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', 'modlist 存在外部改动，保留全部目录和锁');
      const committed = equal(current, after) && (record.afterHash !== record.beforeHash || record.modlistIntent || record.committed);
      const checkBaseline = () => {
        checkLocks(); checkGuards(record.guards);
        if (!sameValue(roots(config).map(rootIdentity), record.rootIdentities) || !sameSource(record.targetSource, bindSource(config)) ||
            digest(fs.readFileSync(path.join(config.instanceDir, 'ModOrganizer.ini'))) !== record.instanceHash) {
          fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '目标来源实体或实例配置已变化');
        }
        if (!equal(readMaybe(path.join(config.profileDir, 'modlist.txt')), current)) fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '恢复期间 modlist 再次变化');
        for (const name of profileNames.slice(1)) {
          const bytes = readMaybe(path.join(config.profileDir, name));
          if ((bytes === null ? null : digest(bytes)) !== record.targetProfiles[name]) fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '目标插件配置已变化：' + name);
        }
        if (fs.existsSync(lockPath(this.dataDir)) || pendingIds(this.dataDir).length || fs.existsSync(restoreLock(this.dataDir)) ||
            pendingRestores(this.dataDir).length || pendingPluginTransactions(this.dataDir).length) fail('TRANSFER_IMPORT_BUSY', '其他写入事务尚未完成');
        for (const entry of record.originalEntries) {
          const file = child(config.modsDir, entry.name), stat = statMaybe(file);
          if (!stat || !sameValue(statIdentity(stat), entry.identity) || stat.isDirectory() !== entry.directory || stat.isSymbolicLink() !== entry.link) {
            fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '原有 MOD 根目录实体变化：' + entry.name);
          }
          if (entry.directory && !entry.link) {
            const meta = readMaybe(path.join(file, 'meta.ini'));
            if ((meta === null ? null : digest(meta)) !== entry.metaHash) fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '原有 meta.ini 变化：' + entry.name);
          }
        }
        const known = new Set([...record.originalEntries.map(item => item.name), ...record.planned.map(item => item.name), path.basename(stagePath), '.elderecho-import.lock']);
        if (fs.readdirSync(config.modsDir).some(name => !known.has(name))) fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', 'MOD 根目录出现外部新增内容');
      };
      const validateContent = content => {
        if (!content || !Array.isArray(content.directories) || !Array.isArray(content.files)) fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '目录内容记录无效');
        for (const relative of [...content.directories.filter(Boolean), ...content.files.map(file => file.relative)]) {
          if (typeof relative !== 'string') fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '内容路径无效');
          relative.split('/').forEach(name => child('.', name));
        }
        if (content.files.some(file => !Number.isSafeInteger(file.bytes) || file.bytes < 0 || !/^[a-f0-9]{64}$/.test(file.sha256))) {
          fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '内容摘要记录无效');
        }
      };
      checkBaseline();
      const destinations = [];
      for (const planned of record.planned) {
        const destination = child(config.modsDir, planned.name), staged = child(stagePath, planned.name);
        validateContent(planned.content);
        const destinationStat = statMaybe(destination), stagedStat = statMaybe(staged);
        if (destinationStat) {
          if (!planned.identity || stagedStat || !sameValue(rootIdentity(destination), planned.identity) ||
              !sameValue(treeContent(await scanTree(destination)), planned.content)) fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '已发布目录存在外部变化：' + destination);
          destinations.push({ planned, destination });
        } else if (committed) fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '已提交布局缺少导入目录：' + destination);
        if (stagedStat && planned.identity && !sameValue(rootIdentity(staged), planned.identity)) fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '暂存子目录实体已变化：' + staged);
      }
      const stageStat = statMaybe(stagePath);
      let stageContent;
      if (stageStat) {
        stageContent = await verifyImportStaging(record);
      }
      const temporary = path.join(config.profileDir, '.elderecho-import-' + record.id + '.tmp');
      const temporaryBytes = readMaybe(temporary);
      if (temporaryBytes !== null && !equal(temporaryBytes, after)) fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '配置临时文件存在外部变化');
      checkBaseline();
      let visualSummary = null;
      if (record.visualSelected) {
        const journal = readMaybe(path.join(recordDir, 'visual-journal.json'));
        if (!committed && journal !== null && JSON.parse(journal).phase === 'completed') {
          fail('VISUAL_RECOVERY_BLOCKED', 'MOD 布局已恢复原文，但画面配置记录为已提交，请核对后处理');
        }
        visualSummary = await VisualImportTransaction.recover({ recordDir });
        if (visualSummary?.residualPaths?.length || visualSummary?.state === 'blocked') fail('VISUAL_RECOVERY_BLOCKED', '画面配置含无法安全恢复的内容', visualSummary);
        record.visualConfig = visualSummary;
      }
      if (committed) {
        const values = (record.uuids || []).filter(validUuid);
        await (await this.#registryFor(config)).sync([...new Set(values)]);
      } else {
        for (const item of destinations.reverse()) {
          checkBaseline();
          if (!sameValue(rootIdentity(item.destination), item.planned.identity) ||
              !sameValue(treeContent(await scanTree(item.destination)), item.planned.content)) fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '撤回前导入目录再次变化');
          await fsp.rm(item.destination, { recursive: true });
        }
      }
      checkBaseline();
      if (committed) for (const item of destinations) {
        if (!sameValue(rootIdentity(item.destination), item.planned.identity) ||
            !sameValue(treeContent(await scanTree(item.destination)), item.planned.content)) fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '提交结果在恢复期间再次变化');
      }
      if (temporaryBytes !== null) await fsp.unlink(temporary);
      if (stageStat) {
        if (!sameValue(rootIdentity(stagePath), record.staging.identity) || !sameValue(treeContent(await scanTree(stagePath)), stageContent)) {
          fail('TRANSFER_IMPORT_RECOVERY_REQUIRED', '清理前暂存目录实体或内容变化');
        }
        await fsp.rm(stagePath, { recursive: true });
      }
      if (committed && record.projectRules?.plan.action === 'create' && !record.projectRules.result) {
        record.projectRules.result = await installRules(config, record.projectRules, recordDir);
      }
      const visualPartial = committed && record.visualSelected && visualSummary?.state !== 'completed';
      record.committed = Boolean(committed); record.phase = committed ? visualPartial ? 'partial' : 'completed' : 'rolled-back';
      record.staging.cleaned = true; record.residualPaths = []; record.releaseIntent = true;
      saveImportRecord(recordPath, record, record.guards);
      checkLocks();
      for (const lock of [...record.locks].reverse()) {
        checkLocks();
        if (statMaybe(lock.file)) fs.unlinkSync(lock.file);
      }
      if (pending.preparationChecksum) cleanupPreparation(preparationPath(this.dataDir, pending.id), pending);
      recovered.push({ id: record.id, recovered: record.phase, committed: Boolean(committed), recordPath, ...(visualSummary ? { visualConfig: visualSummary } : {}) });
    } catch (error) {
      errors.push({ id: pending?.id || id, code: error.code || 'TRANSFER_IMPORT_RECOVERY_REQUIRED', message: error.message,
        details: error.details, recordPath: pending?.recordPath });
    } finally {
      await releaseLease?.(); this.#recovering = false;
    }
    return { pending: pendingImport(this.dataDir), recovered, errors };
  }
  #checkCancelled() { if (this.#controller.signal.aborted) fail('TRANSFER_IMPORT_CANCELLED', '导入已取消'); }
  async #phase(state, message) {
    this.#checkCancelled(); this.#job.state = state; this.#job.message = message;
    await this.#hooks.onPhase?.(state, this.status());
    if (state !== 'publishing') this.#checkCancelled();
  }

  async #execute() {
    const job = this.#job, locks = [], published = [], signal = this.#controller.signal;
    let staging, stagingIdentity, config, target, record, recordGuards, temporary, visualTransaction, preparation;
    let visualPublished = false;
    let keepLocks = false;
    const stagingName = '.elderecho-import-' + job.id;
    const saveRecord = () => {
      saveImportRecord(job.recordPath, record, recordGuards);
    };
    const otherWrites = () => {
      if (fs.existsSync(lockPath(this.dataDir)) || pendingIds(this.dataDir).length ||
          fs.existsSync(restoreLock(this.dataDir)) || pendingRestores(this.dataDir).length || pendingPluginTransactions(this.dataDir).length) {
        fail('TRANSFER_IMPORT_BUSY', '身份、MOD 或插件写入占用了入口');
      }
    };
    const acquire = async (file, bytes) => {
      try { writeFlushed(file, bytes); }
      catch (error) {
        if (error.code === 'EEXIST') {
          let details = { lockPath: file };
          if (file === importLockPath(this.dataDir)) details = pendingImport(this.dataDir);
          else {
            try { details = { ...JSON.parse(fs.readFileSync(file, 'utf8')), lockPath: file }; } catch {}
          }
          fail('TRANSFER_IMPORT_PENDING', '目标已有导入锁，请核对未完成记录', details);
        }
        throw error;
      }
      locks.push({ file, identity: statIdentity(await ordinary(file)), bytes: fs.readFileSync(file) });
    };
    const verifyTarget = (expectedModlist = target.before) => {
      otherWrites();
      for (const lock of locks) if (!sameValue(statIdentity(fs.lstatSync(lock.file)), lock.identity) ||
          !equal(readMaybe(lock.file), lock.bytes)) fail('SOURCE_CHANGED', '导入锁已被外部修改');
      if (staging && !sameValue(rootIdentity(staging), stagingIdentity)) fail('SOURCE_CHANGED', '导入暂存目录实体已变化');
      for (let index = 0; index < target.roots.length; index++) {
        if (!sameValue(rootIdentity(roots(config)[index]), target.roots[index])) fail('SOURCE_CHANGED', '目标来源目录实体变化');
      }
      const currentConfig = sourceConfig(config);
      if (!sameValue(currentConfig, config) || digest(fs.readFileSync(path.join(config.instanceDir, 'ModOrganizer.ini'))) !== target.iniHash) {
        fail('SOURCE_CHANGED', '目标实例配置变化');
      }
      for (const name of profileNames) {
        const expected = name === 'modlist.txt' ? expectedModlist : target.profile[name];
        if (!equal(readMaybe(path.join(config.profileDir, name)), expected)) fail('SOURCE_CHANGED', '目标 Profile 配置发生变化：' + name);
      }
      const own = new Set([path.basename(staging || ''), '.elderecho-import.lock', ...published.map(item => item.name)]);
      const entries = fs.readdirSync(config.modsDir).filter(name => !own.has(name)).sort();
      if (!sameValue(entries, target.entries.map(item => item.name))) fail('SOURCE_CHANGED', '目标 MOD 根目录内容变化');
      for (const entry of target.entries) {
        const file = child(config.modsDir, entry.name), stat = fs.lstatSync(file);
        if (!sameValue(statIdentity(stat), entry.identity) || stat.isSymbolicLink() !== entry.link || stat.isDirectory() !== entry.directory) {
          fail('SOURCE_CHANGED', '目标已有目录实体变化：' + entry.name);
        }
        if (entry.directory && !entry.link && !equal(readMaybe(path.join(file, 'meta.ini')), entry.meta)) {
          fail('SOURCE_CHANGED', '目标已有 meta.ini 变化：' + entry.name);
        }
      }
      for (const item of published) if (!sameValue(rootIdentity(item.destination), item.identity)) {
        fail('SOURCE_CHANGED', '本次已发布目录实体被替换：' + item.destination);
      }
    };
    try {
      this.#checkCancelled();
      config = sourceConfig(job.source); job.destination = config.modsDir; job.source = clone(config);
      assertDataOutsideSource(this.dataDir, config);
      assertIdentitySettled(this.dataDir);
      await fsp.mkdir(this.dataDir, { recursive: true });
      const preparing = { version: 1, id: job.id, pid: process.pid, config, rootIdentities: roots(config).map(rootIdentity) };
      const preparationChecksum = digest(Buffer.from(JSON.stringify(preparing)));
      preparation = { id: job.id, file: preparationPath(this.dataDir, job.id), preparationChecksum };
      atomicJson(preparation.file, { ...preparing, checksum: preparationChecksum });
      const lockBytes = importLockBytes(config, job.id, process.pid, preparationChecksum);
      await acquire(importLockPath(this.dataDir), lockBytes);
      await this.#hooks.afterAppLock?.(this.status());
      await acquire(modsLockPath(config), lockBytes);
      otherWrites();
      await this.#phase('preparing', '正在核对导出包和目标配置');
      const preview = await previewImport({ source: config, packageDir: job.packageDir, visualConfig: job.visualConfigOptions });
      if (typeof job.previewToken !== 'string' || preview.previewToken !== job.previewToken) {
        fail('TRANSFER_PREVIEW_CHANGED', '导入来源、导出包或目标已变化，请刷新预览后重试');
      }
      const pkg = await readTransferPackage(job.packageDir);
      if (pathKey(await fsp.realpath(pkg.root)) !== pathKey(pkg.root) ||
          [config.modsDir, config.profileDir].some(directory => pathsOverlap(pkg.root, directory))) {
        fail('TRANSFER_DESTINATION_OVERLAP', '导出包与目标 MOD 或当前 Profile 路径重叠或含路径链接');
      }
      job.packageDir = pkg.root;
      const captured = captureSource(config);
      if (captured.result.game !== 'Skyrim Special Edition') fail('GAME_ADAPTER_UNSUPPORTED', '导入仅支持 Skyrim Special Edition 实例');
      target = { roots: roots(config).map(rootIdentity), source: captured.result.source,
        before: captured.rawFiles['modlist.txt'], profile: captured.rawFiles,
        iniHash: digest(fs.readFileSync(path.join(config.instanceDir, 'ModOrganizer.ini'))),
        entries: fs.readdirSync(config.modsDir).filter(name => name !== '.elderecho-import.lock').sort().map(name => {
          const file = child(config.modsDir, name), stat = fs.lstatSync(file);
          return { name, identity: statIdentity(stat), directory: stat.isDirectory(), link: stat.isSymbolicLink(),
            meta: stat.isDirectory() && !stat.isSymbolicLink() ? readMaybe(path.join(file, 'meta.ini')) : null };
        }) };
      const after = mergeModlist(target.before, preview.groups);
      job.counts = { mods: preview.totals.mods, groups: preview.totals.groups };
      job.warnings = [...preview.warnings, ...preview.groups.flatMap(group => group.mods.flatMap(mod => mod.warnings.map(message => mod.name + '：' + message)))];
      job.warnings.push(...(preview.visualConfig?.warnings || []));
      const plans = [];
      for (const group of preview.groups) {
        for (const mod of group.mods) plans.push({ name: mod.importName, sourceName: mod.name,
          source: child(path.join(pkg.root, 'mods'), mod.name) });
        const sourceName = group.virtual ? null : (group.sourceName ?? group.name);
        let source = null;
        if (sourceName !== null) {
          const separator = child(path.join(pkg.root, 'mods'), sourceName);
          try { await ordinary(separator, true); source = separator; }
          catch (error) { if (error.code !== 'ENOENT') throw error; }
        }
        plans.push({ name: group.importName, sourceName, source });
      }
      const actualFiles = new Map();
      for (const plan of plans) {
        this.#checkCancelled();
        plan.tree = plan.source ? await scanTree(plan.source, signal) : { directories: [{ relative: '', names: [] }], files: [] };
        for (const file of plan.tree.files) actualFiles.set('mods/' + plan.sourceName + '/' + file.relative, file);
      }
      // Exported packages include all four Profile entries that actually exist.
      for (const name of profileNames) if (pkg.rawFiles[name] !== null) {
        const file = path.join(pkg.root, 'profiles', pkg.manifest.profile, name);
        actualFiles.set('profiles/' + pkg.manifest.profile + '/' + name, await hashFile(file, signal));
      }
      if (pkg.manifest.files !== undefined) {
        if (pkg.manifest.files.length !== actualFiles.size) fail('TRANSFER_CHECKSUM_INVALID', '清单文件集合与导入内容不符');
        for (const expected of pkg.manifest.files) {
          const actual = actualFiles.get(expected.path);
          if (!actual || actual.bytes !== expected.bytes || actual.sha256 !== expected.sha256) {
            fail('TRANSFER_CHECKSUM_INVALID', '导出包摘要校验失败：' + expected.path);
          }
        }
      }
      job.totalFiles = plans.reduce((sum, plan) => sum + plan.tree.files.length, 0);
      job.totalBytes = plans.reduce((sum, plan) => sum + plan.tree.files.reduce((bytes, file) => bytes + file.bytes, 0), 0);
      captured.verify();
      verifyTarget();
      const stagePath = child(config.modsDir, stagingName);
      recordGuards = await secureSubdirectory(config.profileDir, ['ElderEcho', 'imports', job.id]);
      const recordDir = recordGuards.at(-1).directory;
      job.recordPath = path.join(recordDir, 'record.json');
      if (preview.projectRules?.action === 'create') {
        const bytes = await ruleBytes(path.join(pkg.root, 'AGENTS.md'), pkg.projectRules);
        writeFlushed(path.join(recordDir, 'source-project-rules.bin'), bytes);
      }
      const sourceProfiles = path.join(recordDir, 'source-profile');
      await fsp.mkdir(sourceProfiles);
      for (const name of profileNames) if (pkg.rawFiles[name] !== null) writeFlushed(path.join(sourceProfiles, name), pkg.rawFiles[name]);
      writeFlushed(path.join(recordDir, 'before-modlist.txt'), target.before);
      writeFlushed(path.join(recordDir, 'after-modlist.txt'), after);
      const mapping = preview.groups.map(group => ({ name: group.name, importName: group.importName, virtual: group.virtual,
        mods: group.mods.map(({ name, importName, uuid, identity }) => ({ name, importName, uuid, identity })) }));
      writeFlushed(path.join(recordDir, 'name-mapping.json'), Buffer.from(JSON.stringify(mapping, null, 2) + '\n'));
      record = { version: 2, id: job.id, createdAt: new Date().toISOString(), phase: 'prepared', committed: false,
        packageDir: pkg.root, config, targetSource: target.source, beforeHash: digest(target.before), afterHash: digest(after),
        projectRules: preview.projectRules ? { item: pkg.projectRules, plan: preview.projectRules } : null,
        profileFiles: pkg.profileFiles, mapping, published: [], counts: job.counts, residualPaths: [],
        visualSelected: preview.visualConfig?.selectedPaths.length > 0, visualConfigOptions: job.visualConfigOptions,
        rootIdentities: target.roots, guards: recordGuards, instanceHash: target.iniHash,
        targetProfiles: Object.fromEntries(profileNames.map(name => [name, target.profile[name] === null ? null : digest(target.profile[name])])),
        originalEntries: target.entries.map(({ meta, ...entry }) => ({ ...entry, metaHash: meta === null ? null : digest(meta) })),
        locks: locks.map(lock => ({ file: lock.file, identity: lock.identity, bytes: lock.bytes.toString('base64') })),
        staging: { path: stagePath, identity: null },
        planned: plans.map(plan => ({ name: plan.name, sourceName: plan.sourceName, content: treeContent(plan.tree), identity: null, state: 'planned' })),
        uuids: [...new Set(preview.groups.flatMap(group => group.mods.map(mod => mod.uuid)).filter(validUuid))] };
      saveRecord();
      await this.#hooks.afterPreparedRecord?.(this.status());
      // The full record must be durable and the preparation retired before target writes begin.
      fs.unlinkSync(preparation.file);
      preparation = null;
      await fsp.mkdir(stagePath); staging = stagePath;
      stagingIdentity = statIdentity(await ordinary(staging, true));
      record.staging.identity = stagingIdentity; record.phase = 'copying'; saveRecord();
      await this.#phase('copying', '正在复制个人 MOD 到目标暂存目录');
      if (record.visualSelected) {
        const activeVisual = preview.visualConfig.files.filter(file => file.action !== 'skip');
        job.totalFiles += activeVisual.length;
        job.totalBytes += activeVisual.reduce((sum, file) => sum + file.bytes, 0);
        visualTransaction = await VisualImportTransaction.create({ id: job.id, packageDir: pkg.root, plan: preview.visualConfig, recordDir, signal,
          hooks: {
            onBytes: (bytes, file) => { job.currentFile = 'visual-config/' + file.path; job.bytesDone += bytes; },
            onStagedFile: async file => {
              job.currentFile = 'visual-config/' + file.path; job.filesDone++;
              job.visualConfig = visualTransaction.summary();
              await this.#hooks.onVisualStagedFile?.(clone(file), this.status());
            },
            beforePublish: async file => { await this.#hooks.beforeVisualPublish?.(clone(file), this.status()); },
            afterPublish: async file => {
              job.visualConfig = visualTransaction.summary();
              await this.#hooks.afterVisualPublish?.(clone(file), this.status());
            }
          } });
        job.visualConfig = visualTransaction.summary();
        await visualTransaction.stage();
        job.verifiedFiles += activeVisual.length;
        job.visualConfig = visualTransaction.summary(); record.visualConfig = job.visualConfig; saveRecord();
      }
      for (const plan of plans) {
        plan.staged = child(staging, plan.name);
        if (!plan.source) { await fsp.mkdir(plan.staged); continue; }
        await copyTree(plan.source, plan.staged, plan.tree, { signal,
          onBytes: (bytes, relative) => { job.bytesDone += bytes; job.currentFile = plan.name + '/' + relative; },
          onFile: async file => { job.filesDone++; await this.#hooks.onCopiedFile?.(clone(file), this.status()); } });
      }
      await this.#phase('verifying', '正在校验导入内容和目标状态');
      for (const plan of plans) {
        this.#checkCancelled();
        if (plan.source) {
          const current = await scanTree(plan.source, signal);
          if (!sameValue(current.directories.map(item => [item.relative, item.identity]), plan.tree.directories.map(item => [item.relative, item.identity])) ||
              !sameValue(treeContent(current), treeContent(plan.tree))) fail('SOURCE_CHANGED', '导出包目录或内容在复制期间变化：' + plan.source);
        }
        const stagedTree = await scanTree(plan.staged, signal);
        if (!sameValue(treeContent(stagedTree), treeContent(plan.tree))) fail('TRANSFER_VERIFY_FAILED', '导入暂存内容校验失败：' + plan.name);
        plan.stagedTree = stagedTree;
        const planned = record.planned.find(item => item.name === plan.name);
        planned.identity = statIdentity(await ordinary(plan.staged, true)); planned.state = 'staged';
        saveRecord();
        job.verifiedFiles += plan.tree.files.length;
      }
      const packageAfter = await readTransferPackage(pkg.root);
      if (!pkg.manifestBytes.equals(packageAfter.manifestBytes) || profileNames.some(name => !equal(pkg.rawFiles[name], packageAfter.rawFiles[name]))) {
        fail('SOURCE_CHANGED', '导出包清单或 Profile 在复制期间发生变化');
      }
      if (!sameSource(target.source, bindSource(config))) fail('SOURCE_CHANGED', '目标来源目录绑定变化');
      verifyTarget();
      otherWrites();
      this.#checkCancelled();
      await this.#phase('publishing', '正在发布导入目录和禁用布局');
      for (const plan of plans) {
        await this.#hooks.beforePublish?.(plan.name, this.status());
        verifyTarget();
        if (!sameValue(treeContent(await scanTree(plan.staged)), treeContent(plan.stagedTree))) fail('TRANSFER_VERIFY_FAILED', '发布前暂存目录内容变化');
        const destination = child(config.modsDir, plan.name);
        const planned = record.planned.find(item => item.name === plan.name);
        planned.state = 'moving'; record.phase = 'publishing'; saveRecord();
        await publishDirectory(plan.staged, destination);
        const item = { name: plan.name, destination, identity: statIdentity(await ordinary(destination, true)), content: treeContent(plan.stagedTree) };
        published.push(item);
        await this.#hooks.afterDirectoryMove?.(plan.name, this.status());
        planned.state = 'published';
        record.published = published; record.phase = 'publishing'; saveRecord();
        await this.#hooks.afterPublish?.(plan.name, this.status());
      }
      await this.#hooks.beforeReplace?.(this.status());
      verifyTarget();
      for (const item of published) if (!sameValue(treeContent(await scanTree(item.destination)), item.content)) {
        fail('SOURCE_CHANGED', '已发布目录内容被外部修改：' + item.destination);
      }
      temporary = path.join(config.profileDir, '.elderecho-import-' + job.id + '.tmp');
      writeFlushed(temporary, after);
      await this.#hooks.afterTemporary?.(this.status());
      for (const item of published) if (!sameValue(treeContent(await scanTree(item.destination)), item.content)) {
        fail('SOURCE_CHANGED', '替换配置前已发布内容被修改：' + item.destination);
      }
      await visualTransaction?.preflight();
      record.modlistIntent = true; saveRecord();
      renameReplacing(temporary, path.join(config.profileDir, 'modlist.txt'), () => {
        verifyTarget(); checkGuards(recordGuards);
        if (!equal(readMaybe(temporary), after)) fail('SOURCE_CHANGED', '导入临时配置被外部修改');
      });
      temporary = null; job.committed = true; record.committed = true; record.phase = 'committed';
      await this.#hooks.afterModlistReplace?.(this.status());
      if (!equal(readMaybe(path.join(config.profileDir, 'modlist.txt')), after)) fail('TRANSFER_VERIFY_FAILED', '导入布局写后字节校验失败');
      await this.#hooks.afterReplace?.(this.status());
      saveRecord();
      if (visualTransaction) {
        job.visualConfig = await visualTransaction.publish(); visualPublished = true;
        record.visualConfig = job.visualConfig; saveRecord();
      }
      if (record.projectRules?.plan.action === 'create') {
        checkGuards(recordGuards);
        record.projectRules.result = await installRules(config, record.projectRules, recordDir);
        job.warnings.push(record.projectRules.result); saveRecord();
      }
      const values = [...new Set(preview.groups.flatMap(group => group.mods.map(mod => mod.uuid)).filter(validUuid))];
      await (await this.#registryFor(config)).sync(values);
      record.phase = 'completed'; saveRecord();
      job.state = 'completed'; job.message = visualTransaction ? '所选内容已导入' : '个人 MOD 已导入，新增条目全部禁用';
    } catch (error) {
      const cancelled = signal.aborted && job.state !== 'publishing';
      job.state = job.committed ? 'partial' : cancelled ? 'cancelled' : 'failed';
      job.message = job.committed ? '导入布局已提交，后续登记或记录写入未完成' : cancelled ? '导入已取消' : error.message;
      if (job.committed && visualTransaction && !visualPublished) job.message = 'MOD 布局已提交，画面配置未完成';
      if (job.committed && record?.projectRules?.plan.action === 'create' && !record.projectRules.result) {
        keepLocks = true;
        job.message = 'MOD 布局已提交，项目规则未确认完成；请使用导入恢复。';
      }
      if (!cancelled) job.error = { code: error.code || 'IO_ERROR', message: error.message, details: error.details };
      if (visualTransaction && !visualPublished) {
        try { job.visualConfig = await visualTransaction.rollback(); }
        catch (visualError) { keepLocks = true; job.warnings.push('画面配置撤回失败：' + visualError.message); }
        if (record) record.visualConfig = job.visualConfig;
      }
      if (!job.committed) {
        const hadPublished = published.length > 0;
        for (const item of [...published].reverse()) {
          try {
            if (!sameValue(rootIdentity(config.modsDir), target.roots[1]) || path.dirname(item.destination) !== config.modsDir ||
                !sameValue(rootIdentity(item.destination), item.identity) ||
                !sameValue(treeContent(await scanTree(item.destination)), item.content)) throw new Error('已发布内容或目录实体被外部修改');
            await fsp.rm(item.destination, { recursive: true });
            published.splice(published.indexOf(item), 1);
          } catch (rollbackError) {
            job.residualPaths.push(item.destination);
            job.warnings.push('保留无法安全撤回的目录：' + item.destination + '（' + rollbackError.message + '）');
          }
        }
        if (hadPublished) {
          try { verifyTarget(); } catch { keepLocks = true; }
        }
      }
      if (record) {
        record.phase = job.state; record.committed = job.committed; record.error = job.error;
        record.residualPaths = [...job.residualPaths];
        try { saveRecord(); } catch (saveError) { job.warnings.push('导入记录更新失败：' + saveError.message); keepLocks = true; }
      }
      if (job.residualPaths.length) keepLocks = true;
    } finally {
      if (visualTransaction) {
        try { job.visualConfig = await visualTransaction.cleanup(); }
        catch (error) { keepLocks = true; job.warnings.push('画面暂存或锁清理失败：' + error.message); }
        const visual = visualTransaction.summary();
        job.visualConfig = visual;
        job.residualPaths.push(...visual.residualPaths);
        job.warnings.push(...visual.warnings);
        if (visual.residualPaths.length) keepLocks = true;
        if (record) record.visualConfig = visual;
      }
      if (temporary) {
        try {
          if (path.dirname(temporary) !== config.profileDir || !path.basename(temporary).includes(job.id)) throw new Error('临时文件路径不符');
          const bytes = readMaybe(temporary);
          if (bytes !== null && record && digest(bytes) === record.afterHash) await fsp.unlink(temporary);
          else if (bytes !== null) throw new Error('临时文件内容已变化');
        } catch (error) { job.residualPaths.push(temporary); job.warnings.push(error.message); keepLocks = true; }
      }
      if (staging) {
        try {
          if (path.dirname(staging) !== config.modsDir || path.basename(staging) !== stagingName ||
              !sameValue(rootIdentity(config.modsDir), target.roots[1]) || !sameValue(rootIdentity(staging), stagingIdentity)) {
            throw new Error('暂存目录实体或归属不符');
          }
          if (!record) throw new Error('缺少暂存内容记录');
          await verifyImportStaging(record);
          await fsp.rm(staging, { recursive: true });
          if (record) record.staging.cleaned = true;
        } catch (error) { job.residualPaths.push(staging); job.warnings.push('暂存目录清理失败：' + error.message); keepLocks = true; }
      }
      if (record && !keepLocks) {
        try { record.releaseIntent = true; saveRecord(); }
        catch (error) { keepLocks = true; job.warnings.push('释放锁前保存记录失败：' + error.message); }
      }
      for (const lock of [...locks].reverse()) {
        try {
          if (!sameValue(statIdentity(await ordinary(lock.file)), lock.identity) || !equal(readMaybe(lock.file), lock.bytes)) {
            throw new Error('导入锁已被外部修改');
          }
          if (!keepLocks) {
            await fsp.unlink(lock.file);
            if (record) { record.releasedLocks = [...(record.releasedLocks || []), lock.file]; saveRecord(); }
          }
        } catch (error) { job.warnings.push('保留导入锁：' + lock.file + '（' + error.message + '）'); keepLocks = true; }
      }
      if (preparation && !keepLocks) cleanupPreparation(preparation.file, preparation);
      if (keepLocks) job.warnings.push('请核对导入记录和残留路径后人工处理保留的导入锁');
      if (keepLocks && job.committed) {
        job.state = 'partial'; job.message = '导入布局已提交，后续登记、清理或记录需要核对';
      }
      if (record && (job.residualPaths.length || keepLocks)) {
        record.phase = job.state;
        record.residualPaths = [...job.residualPaths];
        record.warnings = [...job.warnings];
        try { saveRecord(); } catch {}
      }
      job.currentFile = null; job.busy = false; job.updatedAt = new Date().toISOString();
      this.#finished.set(job.id, clone(job));
      if (this.#finished.size > 16) this.#finished.delete(this.#finished.keys().next().value);
    }
  }
}
