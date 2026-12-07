import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ElderEchoError, fail } from './errors.mjs';
import { captureSource, hash, nameKey } from './mo2.mjs';
import { child, sourceConfig, readDirectoryIds, sameSource, pathKey } from './source.mjs';
import { uuidMeta, setUuid, validUuid } from './text.mjs';
import { completeIdentitySetup } from './identity-setup.mjs';
import { computeBatchInheritance } from './batch-inheritance.mjs';
import { backupVersion } from './snapshots.mjs';
import { assertDataOutsideSource, readMaybe, writeFlushed, renameReplacing } from './app-data.mjs';
import { journalRoot, lockPath, pendingIds, readLock, ownerAlive, acquireLock, releaseLock,
  assertIdentitySettled, cleanupJournal, cleanupRetiredJournals } from './identity-journal.mjs';

const encode = bytes => bytes === null ? null : bytes.toString('base64');
const decode = bytes => bytes === null ? null : Buffer.from(bytes, 'base64');
const digest = bytes => bytes === null ? null : hash(bytes);
const equal = (a, b) => digest(a) === digest(b);
const directoryEqual = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function fastDirectory(dir) {
  if (pathKey(fs.realpathSync.native(dir)) !== pathKey(dir)) fail('RECOVERY_REQUIRED', '目录已变为另一来源的链接');
  const stat = fs.statSync(dir, { bigint: true });
  if (!stat.isDirectory() || stat.ino === 0n) fail('SOURCE_ID_UNAVAILABLE', '目录即时标识不可用');
  return [stat.dev, stat.ino, stat.birthtimeNs].map(String);
}

const rootDirectories = config => [config.instanceDir, config.profileDir, config.modsDir, config.profilesDir];

function safeData(dataDir, config) {
  for (const file of [dataDir, journalRoot(dataDir), lockPath(dataDir)]) assertDataOutsideSource(file, config);
}

function normal(mod) {
  if (!mod || mod.role !== 'mod') fail('IDENTITY_INELIGIBLE', '只能操作实际存在的普通 MOD');
  return mod;
}
function unique(mod) {
  normal(mod);
  if (mod.identity !== 'valid') fail('IDENTITY_INELIGIBLE', mod.name + ' 的 UUID 缺失、无效或不唯一');
  return mod;
}
function recipient(mod) {
  normal(mod);
  if (!['valid', 'missing'].includes(mod.identity)) fail('IDENTITY_INELIGIBLE', '接收方身份无效或重复，须先处理异常');
  return mod;
}

export class IdentityManager {
  constructor(dataDir, { registry, registryFor, synchronize, store, afterStep, afterCommit } = {}) {
    this.dataDir = path.resolve(dataDir); this.registry = registry; this.synchronize = synchronize;
    this.registryFor = registryFor;
    this.store = store; this.afterStep = afterStep; this.afterCommit = afterCommit;
    this.plans = new Map();
  }

  describe(input, request) {
    if (!request || !['initialize', 'reassign', 'resolve-duplicate', 'transfer', 'swap', 'inherit', 'inherit-batch'].includes(request.action)) {
      fail('IDENTITY_ACTION_INVALID', '未知身份操作');
    }
    const capture = captureSource(input, { deferVerification: true }), state = capture.result, config = state.config;
    safeData(this.dataDir, config);
    if (state.issues.some(item => ['MOD_LINK_UNSUPPORTED', 'IDENTITY_READ_FAILED'].includes(item.code))) {
      fail('IDENTITY_INELIGIBLE', '有无法可靠检查身份的 MOD，不能确认实例内唯一性');
    }
    const find = name => normal(state.inventory.find(mod => typeof name === 'string' && nameKey(mod.name) === nameKey(name)));
    const changes = [], sequence = []; let historyHash = null, noop = null, batch = null;
    const add = (mod, uuid, fresh = false) => { changes.push({ name: mod.name, uuid, fresh }); return mod; };
    const step = (mod, clear = false) => sequence.push({ name: mod.name, clear });
    const transfer = (b, a, swap) => {
      unique(b); recipient(a);
      if (b.name === a.name) fail('IDENTITY_INELIGIBLE', '两个选择必须是不同当前 MOD');
      if (swap) unique(a);
      add(b, swap ? a.uuid : null, !swap); add(a, b.uuid);
      if (swap) { step(b, true); step(a); step(b); }
      else { step(b); step(a); }
    };
    if (request.action === 'initialize') {
      const targets = request.names === undefined ? state.inventory.filter(mod => mod.role === 'mod' && mod.identity === 'missing') :
        Array.isArray(request.names) ? request.names.map(find) : fail('IDENTITY_ACTION_INVALID', '初始化目标必须为名称数组');
      for (const mod of targets) {
        if (mod.identity !== 'missing') fail('IDENTITY_INELIGIBLE', mod.name + ' 不属于缺失身份');
        add(mod, null, true); step(mod);
      }
      if (!targets.length) noop = '没有需要初始化的普通 MOD';
    } else if (request.action === 'reassign') {
      const mod = find(request.name); add(mod, null, true); step(mod);
    } else if (request.action === 'resolve-duplicate') {
      const keeper = find(request.keeper);
      if (keeper.identity !== 'duplicate' || !validUuid(keeper.uuid)) fail('IDENTITY_INELIGIBLE', '所选保留者当前不属于重复 UUID');
      add(keeper, keeper.uuid);
      changes.at(-1).unchanged = true;
      for (const mod of state.inventory.filter(mod => mod.role === 'mod' && mod.uuid === keeper.uuid && mod.name !== keeper.name)) {
        add(mod, null, true); step(mod);
      }
    } else if (['transfer', 'swap'].includes(request.action)) {
      if (!Array.isArray(request.names) || request.names.length !== 2) fail('IDENTITY_ACTION_INVALID', '需要两个有先后顺序的当前 MOD');
      transfer(find(request.names[0]), find(request.names[1]), request.action === 'swap');
    } else if (request.action === 'inherit-batch') {
      const record = this.store.readRecord(request.backupId, config), snapshot = record.snapshot;
      if (!sameSource(snapshot.source, state.source)) fail('SOURCE_MISMATCH', '所选历史记录不属于当前来源');
      historyHash = backupVersion(record);
      const computed = computeBatchInheritance({ historicalMods: snapshot.modConfig.mods,
        inventory: state.inventory, pairs: request.pairs, issues: state.issues });
      changes.push(...computed.changes); sequence.push(...computed.sequence);
      batch = { pairs: computed.pairs, recoveryTarget: computed.recoveryTarget };
      if (computed.noop) noop = '本批全部目标已经持有对应历史身份';
    } else {
      const record = this.store.readRecord(request.backupId, config), snapshot = record.snapshot;
      if (!sameSource(snapshot.source, state.source)) fail('SOURCE_MISMATCH', '所选历史记录不属于当前来源');
      const h = snapshot.modConfig.mods.find(mod => mod.uuid === request.historyUuid?.toLowerCase());
      if (!h || !validUuid(h.uuid)) fail('IDENTITY_INELIGIBLE', '历史 UUID 记录不存在或无效');
      historyHash = backupVersion(record);
      const a = recipient(find(request.target));
      const owners = state.inventory.filter(mod => mod.role === 'mod' && mod.uuid === h.uuid);
      if (owners.length > 1) fail('IDENTITY_INELIGIBLE', '历史 UUID 被多个当前 MOD 持有', { holders: owners.map(mod => mod.name) });
      if (!owners.length) { add(a, h.uuid); step(a); }
      else if (owners[0].name === a.name) noop = '当前目标已经持有该历史身份';
      else {
        const mode = request.holderMode || 'new';
        if (!['new', 'replace'].includes(mode)) fail('IDENTITY_ACTION_INVALID', '原持有者后续身份选项无效');
        transfer(owners[0], a, mode === 'replace');
      }
    }
    if (new Set(changes.map(mod => mod.name)).size !== changes.length) fail('IDENTITY_ACTION_INVALID', '操作目标重复');
    const dirs = changes.map(mod => child(config.modsDir, mod.name));
    const ids = dirs.length ? readDirectoryIds(dirs) : [];
    const entries = changes.map((mod, index) => {
      const before = readMaybe(path.join(dirs[index], 'meta.ini'));
      // Validate the planned local edit before allocating any permanent UUID.
      setUuid(before, mod.fresh ? '00000000-0000-4000-8000-000000000001' : mod.uuid, { repair: true });
      return { ...mod, directory: ids[index], fastDirectory: fastDirectory(dirs[index]), before };
    });
    capture.verify();
    const fingerprint = hash(Buffer.from(JSON.stringify({ source: state.source, historyHash, changes,
      inventory: state.inventory.map(mod => [mod.name, mod.role, mod.identity, mod.uuid]),
      entries: entries.map(entry => [entry.name, entry.directory, entry.fastDirectory, digest(entry.before)]) })));
    return { capture, state, config, request, entries, sequence, fingerprint, noop, batch };
  }

  prepare(input, request) {
    assertIdentitySettled(this.dataDir);
    const plan = this.describe(input, structuredClone(request)), id = crypto.randomUUID();
    this.plans.clear();
    this.plans.set(id, plan);
    return { planId: id, action: request.action, requiresConfirmation: !plan.noop || request.action === 'initialize', noop: plan.noop,
      changes: plan.entries.map(entry => ({ name: entry.name, oldUuid: uuidMeta(entry.before).uuid,
        newUuid: entry.fresh ? null : entry.uuid, issueNew: entry.fresh, unchanged: !!entry.unchanged })),
      ...(plan.batch ? { batch: plan.batch } : {}),
      warning: '只改当前 MOD 身份；旧快照保持不变。重新分配会改变以后与旧快照的自动匹配。' };
  }

  recordPath(id) { return path.join(journalRoot(this.dataDir), id, 'record.json'); }
  metadataPath(record, entry) { return path.join(child(record.config.modsDir, entry.name), 'meta.ini'); }
  temporaryPath(record, entry) { return path.join(child(record.config.modsDir, entry.name), '.elderecho-identity-' + record.id + '.tmp'); }

  verifyDirectories(record, entry = null) {
    const config = sourceConfig(record.config);
    safeData(this.dataDir, config);
    if (entry) {
      if (rootDirectories(config).some((dir, index) => !directoryEqual(fastDirectory(dir), record.fastSource[index])) ||
          !directoryEqual(fastDirectory(child(config.modsDir, entry.name)), entry.fastDirectory)) {
        fail('RECOVERY_REQUIRED', '写入前目录实体已变化');
      }
      return;
    }
    const ids = readDirectoryIds([config.instanceDir, config.profileDir, config.modsDir, config.profilesDir,
      ...record.entries.map(entry => child(config.modsDir, entry.name))]);
    const [instance, profile, mods, profiles] = ids;
    if (!sameSource(record.source, { instance, profile, mods, profiles }) ||
        record.entries.some((entry, index) => !directoryEqual(entry.directory, ids[index + 4]))) {
      fail('RECOVERY_REQUIRED', '来源或 MOD 目录实体已变化，保留备份，不写入替代目录');
    }
  }

  applyBytes(record, entry, bytes, expected) {
    this.verifyDirectories(record, entry);
    const file = this.metadataPath(record, entry), current = readMaybe(file);
    if (!equal(current, expected)) fail('IDENTITY_STALE', '身份文件被外部修改，未覆盖：' + entry.name);
    const temporary = this.temporaryPath(record, entry);
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    try {
      if (bytes === null) { if (current !== null) fs.unlinkSync(file); }
      else {
        writeFlushed(temporary, bytes);
        renameReplacing(temporary, file, () => {
          this.verifyDirectories(record, entry);
          if (!equal(readMaybe(file), expected)) fail('IDENTITY_STALE', '身份文件在提交或占用重试期间变化');
        });
      }
    } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
    if (!equal(readMaybe(file), bytes)) fail('IDENTITY_VERIFY_FAILED', '身份文件写后核验失败：' + entry.name);
  }

  verifyFinal(record, target = 'after') {
    this.verifyDirectories(record);
    const state = captureSource(record.config).result;
    for (const entry of record.entries) this.verifyEntry(record, entry, state, target);
    return state;
  }

  verifyEntry(record, entry, state, target = 'after') {
    const bytes = decode(entry[target]);
    if (!equal(readMaybe(this.metadataPath(record, entry)), bytes)) fail('IDENTITY_VERIFY_FAILED', '恢复后的身份原文不符');
    const meta = uuidMeta(bytes);
    if (meta.identity === 'valid' && state.inventory.filter(mod => mod.uuid === meta.uuid).length !== 1) {
      fail('IDENTITY_VERIFY_FAILED', '恢复后的身份仍不唯一');
    }
  }

  cleanup(record) {
    for (const entry of record.entries) {
      const temporary = this.temporaryPath(record, entry);
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    }
    cleanupJournal(this.dataDir, record.id);
  }

  loadRecord(id) {
    let envelope;
    try { envelope = JSON.parse(fs.readFileSync(this.recordPath(id), 'utf8')); }
    catch { fail('RECOVERY_REQUIRED', '身份恢复记录不完整，保留原文件等待检查'); }
    const record = envelope.record;
    if (!record || record.id !== id || record.version !== 1 ||
        hash(Buffer.from(JSON.stringify(record))) !== envelope.checksum || !Array.isArray(record.entries) ||
        !record.entries.length || !['before', 'after'].includes(record.recoveryTarget)) fail('RECOVERY_REQUIRED', '身份恢复记录校验失败');
    const names = new Set();
    for (const entry of record.entries) {
      child(record.config.modsDir, entry.name);
      if (names.has(entry.name)) fail('RECOVERY_REQUIRED', '恢复记录包含重复目标'); names.add(entry.name);
      for (const field of ['before', 'after']) {
        if (entry[field] !== null && (typeof entry[field] !== 'string' || encode(decode(entry[field])) !== entry[field])) {
          fail('RECOVERY_REQUIRED', '身份备份字节损坏');
        }
      }
      if (uuidMeta(decode(entry.after)).identity !== 'valid') fail('RECOVERY_REQUIRED', '恢复目标 UUID 无效');
    }
    return record;
  }

  recoverRecord(record) {
    this.verifyDirectories(record);
    const committed = fs.existsSync(path.join(path.dirname(this.recordPath(record.id)), 'committed'));
    const target = committed ? 'after' : record.recoveryTarget;
    const current = new Map(), desired = new Map();
    for (const entry of record.entries) {
      const bytes = readMaybe(this.metadataPath(record, entry));
      const allowed = [decode(entry.before), decode(entry.after),
        setUuid(decode(entry.before), null, { repair: true }), setUuid(decode(entry.after), null, { repair: true })];
      if (!allowed.some(value => equal(value, bytes))) fail('RECOVERY_REQUIRED', '身份文件存在外部修改，保留原始备份：' + entry.name);
      current.set(entry.name, bytes); desired.set(entry.name, decode(entry[target]));
    }
    const state = captureSource(record.config).result, affected = new Set(record.entries.map(entry => entry.name));
    for (const bytes of desired.values()) {
      const meta = uuidMeta(bytes);
      if (meta.uuid && state.inventory.some(mod => !affected.has(mod.name) && mod.uuid === meta.uuid)) {
        fail('RECOVERY_REQUIRED', '恢复目标身份已被其他 MOD 持有，未覆盖现状');
      }
    }
    if (record.entries.some(entry => !equal(current.get(entry.name), desired.get(entry.name)))) {
      // Clearing the affected identities first makes both rollback and roll-forward safe to interrupt.
      for (const entry of record.entries) {
        const previous = current.get(entry.name), cleared = setUuid(previous, null, { repair: true });
        if (!equal(previous, cleared)) this.applyBytes(record, entry, cleared, previous);
        current.set(entry.name, cleared);
      }
      for (const entry of record.entries) {
        this.applyBytes(record, entry, desired.get(entry.name), current.get(entry.name));
      }
    }
    this.verifyFinal(record, target); this.cleanup(record);
    return { id: record.id, recovered: target === 'after' ? 'completed' : 'rolled-back' };
  }

  async recoverAll() {
    const old = readLock(this.dataDir);
    if (old && ownerAlive(old)) return { pending: true, busy: true };
    if (old) fs.unlinkSync(lockPath(this.dataDir));
    cleanupRetiredJournals(this.dataDir);
    const ids = pendingIds(this.dataDir);
    if (!ids.length) return { pending: false, recovered: [] };
    const lockId = crypto.randomUUID(); acquireLock(this.dataDir, lockId);
    const recovered = [], errors = [];
    try {
      for (const id of ids) {
        const dir = path.dirname(this.recordPath(id));
        if (fs.readdirSync(dir).length === 0) { fs.rmdirSync(dir); continue; }
        try { recovered.push(this.recoverRecord(this.loadRecord(id))); }
        catch (error) { errors.push({ id, code: error.code || 'RECOVERY_REQUIRED', message: error.message }); }
      }
    } finally { releaseLock(this.dataDir, lockId); }
    return { pending: pendingIds(this.dataDir).length > 0, recovered, errors };
  }

  async execute(planId, { confirmed = false, onProgress } = {}) {
    if (confirmed !== true) fail('CONFIRMATION_REQUIRED', '身份写入必须由用户明确确认');
    const saved = this.plans.get(planId);
    if (!saved) fail('IDENTITY_PLAN_EXPIRED', '身份操作已失效，请重新选择');
    assertIdentitySettled(this.dataDir); safeData(this.dataDir, saved.config);
    acquireLock(this.dataDir, planId);
    let record, journalReady = false;
    const progress = async (stage, completed, total, name) => {
      if (typeof onProgress !== 'function') return;
      try { await onProgress({ stage, completed, total, ...(name === undefined ? {} : { name }) }); } catch {}
      await new Promise(resolve => setImmediate(resolve));
    };
    const batchResult = (batch, outcome) => batch ? { ...batch,
      pairs: batch.pairs.map(pair => ({ ...pair,
        outcome: outcome === 'success' ? (pair.unchanged ? 'unchanged' : 'completed') : outcome })) } : null;
    try {
      this.plans.delete(planId);
      const fresh = this.describe(saved.config, saved.request);
      if (fresh.fingerprint !== saved.fingerprint) fail('IDENTITY_STALE', '对象或身份状态已变化，请重新打开操作');
      const initialize = fresh.request.action === 'initialize';
      const fullInitialize = initialize && fresh.request.names === undefined;
      const issuing = fresh.entries.filter(entry => entry.fresh);
      await progress('issuing', 0, issuing.length);
      if (issuing.length || initialize) {
        const registry = this.registryFor ? this.registryFor(fresh.config) : this.registry;
        if (!registry || !this.synchronize) fail('REGISTRY_UNAVAILABLE', '新 UUID 签发尚未准备好');
        await this.synchronize(fresh.state, registry);
        for (const [index, entry] of issuing.entries()) {
          entry.uuid = await registry.issue();
          await progress('issuing', index + 1, issuing.length, entry.name);
        }
      }
      fresh.capture.verify();
      if (fresh.noop) {
        await progress('writing', 0, 0);
        await progress('verifying', 0, 0);
        fresh.capture.verify();
        const identitySetup = fullInitialize ? completeIdentitySetup(fresh.state) : undefined;
        await progress('completed', 0, 0);
        return { ok: true, noop: fresh.noop, changed: [], ...(identitySetup ? { identitySetup } : {}),
          ...(fresh.batch ? { batch: batchResult(fresh.batch, 'success') } : {}) };
      }
      record = { version: 1, id: planId, action: saved.request.action, config: fresh.config, source: fresh.state.source,
        fastSource: rootDirectories(fresh.config).map(fastDirectory),
        ...(fresh.batch ? { batch: fresh.batch } : {}),
        recoveryTarget: fresh.batch?.recoveryTarget || (['resolve-duplicate', 'reassign'].includes(saved.request.action) &&
          fresh.entries.some(entry => uuidMeta(entry.before).identity !== 'valid' ||
            fresh.state.inventory.find(mod => mod.name === entry.name).identity === 'duplicate') ? 'after' : 'before'),
        entries: fresh.entries.map(entry => ({ name: entry.name, directory: entry.directory, fastDirectory: entry.fastDirectory,
          before: encode(entry.before), after: encode(entry.unchanged ? entry.before : setUuid(entry.before, entry.uuid, { repair: true })) })) };
      const dir = path.dirname(this.recordPath(planId)); fs.mkdirSync(dir, { recursive: true });
      writeFlushed(this.recordPath(planId), Buffer.from(JSON.stringify({ record, checksum: hash(Buffer.from(JSON.stringify(record))) })));
      journalReady = true;
      const current = new Map(record.entries.map(entry => [entry.name, decode(entry.before)]));
      await progress('writing', 0, fresh.sequence.length);
      for (const [index, step] of fresh.sequence.entries()) {
        const entry = record.entries.find(item => item.name === step.name);
        const next = step.clear ? setUuid(current.get(step.name), null) : decode(entry.after);
        this.applyBytes(record, entry, next, current.get(step.name)); current.set(step.name, next);
        await this.afterStep?.({ index, record });
        await progress('writing', index + 1, fresh.sequence.length, step.name);
      }
      await progress('verifying', 0, record.entries.length);
      this.verifyDirectories(record);
      const finalState = captureSource(record.config).result;
      for (const [index, entry] of record.entries.entries()) {
        this.verifyEntry(record, entry, finalState);
        await progress('verifying', index + 1, record.entries.length, entry.name);
      }
      // Recheck after progress callbacks have yielded to external writers.
      this.verifyFinal(record);
      writeFlushed(path.join(dir, 'committed'), Buffer.alloc(0));
      await this.afterCommit?.({ record });
      const identitySetup = fullInitialize ? completeIdentitySetup(this.verifyFinal(record)) : undefined;
      this.cleanup(record);
      await progress('completed', record.entries.length, record.entries.length);
      return { ok: true, action: record.action, changed: record.entries.filter(entry => entry.before !== entry.after)
        .map(entry => ({ name: entry.name, uuid: uuidMeta(decode(entry.after)).uuid })),
        ...(identitySetup ? { identitySetup } : {}),
        ...(record.batch ? { batch: batchResult(record.batch, 'success') } : {}) };
    } catch (error) {
      if (journalReady) {
        try {
          const recovery = this.recoverRecord(record);
          throw new ElderEchoError('IDENTITY_WRITE_FAILED', '身份操作失败，已处理到可核对状态', { cause: error.message, recovery,
            ...(record.batch ? { batch: batchResult(record.batch, recovery.recovered) } : {}) });
        } catch (recoveryError) {
          if (recoveryError.code === 'IDENTITY_WRITE_FAILED') throw recoveryError;
          throw new ElderEchoError('RECOVERY_REQUIRED', '身份操作未完成，已保留原文备份并阻止后续写入',
            { cause: error.message, recovery: recoveryError.message,
              ...(record.batch ? { batch: batchResult(record.batch, 'pending') } : {}) });
        }
      }
      if (record && fs.existsSync(this.recordPath(planId))) cleanupJournal(this.dataDir, planId);
      if (saved.batch) error.details = { ...error.details, batch: batchResult(saved.batch, 'pending') };
      throw error;
    } finally { releaseLock(this.dataDir, planId); }
  }
}
