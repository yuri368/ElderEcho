import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import { fail, errorResult } from './errors.mjs';
import { sourceConfig, bindSource, sameSource } from './source.mjs';
import { captureSource, hash } from './mo2.mjs';
import { textBytes, validUuid } from './text.mjs';
import { SnapshotStore } from './snapshots.mjs';
import { ModRestoreManager } from './mod-restore.mjs';
import { PluginTransaction } from './plugin-transaction.mjs';
import { resolvePluginAdapter, captureAvailability, PLUGIN_FILES, PLUGIN_ADAPTER_IDS } from './plugin-adapter.mjs';
import { collectAttachedTargets, computeAttachedPlugins, validateAttachedPlugins } from './attached-plugins.mjs';
import { assertDataOutsideSource, atomicJson, readMaybe } from './app-data.mjs';
import { assertIdentitySettled } from './identity-journal.mjs';

const digest = bytes => bytes === null ? null : hash(bytes);
const equal = (a, b) => a === null ? b === null : b !== null && a.equals(b);
const encode = bytes => bytes === null ? null : bytes.toString('base64');
const decode = value => value === null ? null : Buffer.from(value, 'base64');
const files = config => Object.fromEntries(PLUGIN_FILES.map(name => [name, readMaybe(path.join(config.profileDir, name))]));
const refresh = '磁盘结果已核对；请在 MO2 手动刷新并核对，不代表 MO2 内存已同步';
const qualification = (snapshot, state, targets) => JSON.stringify({
  targets: targets.targets.map(item => [item.key, item.enabled, item.sources.map(s => s.uuid)]),
  qualified: snapshot.modConfig.mods.filter(mod => mod.enabled && state.mods.some(current => current.uuid === mod.uuid)).map(mod => mod.uuid)
});
function protectedRows(bytes, authorized, stars) {
  if (bytes === null) return null;
  return textBytes(bytes).text.split(/\r\n|\r|\n/).filter(raw => {
    if (!raw.trim() || raw.trimStart().startsWith('#')) return false;
    const name = stars && raw.startsWith('*') ? raw.slice(1) : raw;
    return !authorized.has(name.toLowerCase());
  });
}
function verifyBoundary(before, after, authorized) {
  for (const name of ['plugins.txt', 'loadorder.txt']) {
    if (JSON.stringify(protectedRows(before[name], authorized, name === 'plugins.txt')) !==
        JSON.stringify(protectedRows(after[name], authorized, name === 'plugins.txt'))) {
      fail('PLUGIN_STAGE_CHANGED', '阶段间出现范围外插件配置变化，插件阶段已暂停', { name });
    }
  }
  if (!equal(before['lockedorder.txt'], after['lockedorder.txt'])) fail('PLUGIN_STAGE_CHANGED', '阶段间锁定配置改变，插件阶段已暂停');
}

export class PluginRestoreManager {
  constructor(dataDir, options = {}) {
    this.dataDir = path.resolve(dataDir); this.store = options.store || new SnapshotStore(this.dataDir);
    this.mod = options.modRestore || new ModRestoreManager(this.dataDir);
    this.transaction = options.transaction || new PluginTransaction(this.dataDir, options.transactionHooks);
    this.adapter = options.adapterResolver || resolvePluginAdapter;
    this.afterMod = options.afterMod; this.beforePlugin = options.beforePlugin;
  }
  safe(config) {
    for (const dest of [this.dataDir, path.join(this.dataDir, 'attached-tasks'), path.join(this.dataDir, 'plugin-restores')]) assertDataOutsideSource(dest, config);
  }
  taskFile(id) {
    if (!validUuid(id)) fail('ATTACHED_TASK_INVALID', '附带恢复任务 ID 无效');
    return path.join(this.dataDir, 'attached-tasks', id + '.json');
  }
  async acquireTaskLease() {
    const key = crypto.createHash('sha256').update(this.dataDir.toLowerCase()).digest('hex');
    const server = net.createServer(socket => socket.destroy());
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen('\\\\.\\pipe\\elderecho-attached-task-' + key, resolve);
    }).catch(error => fail('ATTACHED_TASK_RUNNING', '插件恢复或备份管理正在执行，请稍后重试', error.message));
    server.unref();
    return () => new Promise(resolve => server.close(resolve));
  }
  publishTask(task) { atomicJson(this.taskFile(task.id), { task, checksum: hash(Buffer.from(JSON.stringify(task))) }); }
  saveTask(task) { this.safe(sourceConfig(task.config)); this.publishTask(task); }
  readTask(id) {
    let envelope;
    try { envelope = JSON.parse(fs.readFileSync(this.taskFile(id), 'utf8')); }
    catch { fail('ATTACHED_TASK_INVALID', '附带恢复任务无法读取'); }
    const task = envelope?.task;
    if (task?.id !== id || task.version !== 1 || hash(Buffer.from(JSON.stringify(task))) !== envelope.checksum) fail('ATTACHED_TASK_INVALID', '附带恢复任务摘要不符');
    return task;
  }
  tasks() {
    const dir = path.join(this.dataDir, 'attached-tasks');
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter(name => /^[0-9a-f-]{36}\.json$/i.test(name)).map(name => {
      try { const t = this.readTask(name.slice(0, -5)); return { id: t.id, snapshotId: t.snapshotId, phase: t.phase,
        modStage: t.modStage, pluginStage: t.pluginStage, createdAt: t.createdAt, profile: t.config?.profile,
        profileDir: t.config?.profileDir, endedAt: t.endedAt }; }
      catch (error) { return { id: name.slice(0, -5), invalid: true, message: error.message }; }
    });
  }
  snapshot(input, id) {
    const config = sourceConfig(input); this.safe(config);
    const snapshot = this.store.read(id, config);
    if (!sameSource(snapshot.source, bindSource(config))) fail('SOURCE_MISMATCH', '插件只能还原到同一 MO2 实例与 Profile');
    const iniHash = digest(readMaybe(path.join(config.instanceDir, 'ModOrganizer.ini'))), adapter = this.adapter(config);
    if (!PLUGIN_ADAPTER_IDS.includes(adapter.id)) fail('PLUGIN_ADAPTER_UNSUPPORTED', '插件适配器未验证');
    this.verifyAdapter(config, adapter, iniHash);
    return { config, snapshot, adapter, iniHash };
  }
  verifyAdapter(config, adapter, iniHash) {
    if (digest(readMaybe(path.join(config.instanceDir, 'ModOrganizer.ini'))) !== iniHash ||
        (adapter.dependencies || []).some(item => digest(readMaybe(item.file)) !== item.hash)) {
      fail('SOURCE_CHANGED', '插件适配器的实例配置或依赖已变化');
    }
  }
  async restoreIndependent(input, id) {
    assertIdentitySettled(this.dataDir);
    const { config, snapshot, adapter, iniHash } = this.snapshot(input, id), baseline = files(config);
    const changes = PLUGIN_FILES.map(name => {
      const record = snapshot.pluginConfig.files[name];
      if (!record.present) fail('PLUGIN_BACKUP_INCOMPLETE', '备份缺少原生插件文件，未修改任何目标文件', { name });
      return { name, before: baseline[name], after: Buffer.from(record.bytesBase64, 'base64') };
    });
    const orderNames = new Set(textBytes(changes[1].after).text.split(/\r\n|\r|\n/)
      .filter(line => line.trim() && !line.trimStart().startsWith('#')).map(name => name.toLowerCase()));
    for (const line of textBytes(changes[2].after).text.split(/\r\n|\r|\n/)) {
      if (!line.trim() || line.trimStart().startsWith('#')) continue;
      const lock = line.match(/^(.+)\|(\d+)$/);
      if (!lock || !orderNames.has(lock[1].toLowerCase())) fail('PLUGIN_BACKUP_INCONSISTENT', '备份锁定记录不在备份加载顺序中，未写入', { line });
    }
    if (changes.every(item => equal(item.before, item.after))) {
      this.verifyAdapter(config, adapter, iniHash);
      return { ok: true, pluginStage: 'already-matches', modStage: 'not-selected', refresh };
    }
    const result = await this.transaction.execute(config, snapshot.source, changes, { beforeWrite: () => this.verifyAdapter(config, adapter, iniHash) });
    return { ...result, modStage: 'not-selected', pluginStage: 'completed', refresh };
  }
  currentForTask(task) {
    const { config, snapshot, adapter, iniHash } = this.snapshot(task.config, task.snapshotId);
    const capture = captureSource(config), state = capture.result;
    if (!sameSource(task.source, state.source)) fail('SOURCE_MISMATCH', '任务来源已改变');
    let expectedHash = task.modHash;
    if (task.modTaskId) {
      const modRecord = this.mod.load(task.modTaskId);
      if (modRecord.phase !== 'committed') fail('MOD_STAGE_NOT_COMPLETED', '须先核对 MOD 中断记录，不能继续插件阶段');
      expectedHash = modRecord.afterHash;
    }
    if (digest(capture.rawFiles['modlist.txt']) !== expectedHash) fail('MOD_STAGE_CHANGED', '已完成的 MOD 配置变化，不重放 MOD 阶段');
    const targets = collectAttachedTargets(snapshot, state);
    if (qualification(snapshot, state, targets) !== task.targetSignature) {
      fail('ATTACHED_QUALIFICATION_CHANGED', '历史 MOD 身份或参与资格已变化，插件阶段暂停');
    }
    return { config, snapshot, adapter, iniHash, capture, state, targets };
  }
  async pluginStage(task) {
    assertIdentitySettled(this.dataDir);
    const current = this.currentForTask(task), { config, snapshot, adapter, iniHash, capture, state, targets } = current;
    const baseline = Object.fromEntries(PLUGIN_FILES.map(name => [name, capture.rawFiles[name]]));
    if (baseline['plugins.txt'] !== null && adapter.writeEncodings &&
        !adapter.writeEncodings.includes(textBytes(baseline['plugins.txt']).encoding)) {
      fail('ATTACHED_FORMAT_UNSUPPORTED', '目标 MO2 的该插件编码尚未适配，不重编码写入');
    }
    verifyBoundary(Object.fromEntries(PLUGIN_FILES.map(name => [name, decode(task.initialPlugins[name])])), baseline,
      new Set(targets.targets.map(item => item.key)));
    const availability = captureAvailability(state, adapter);
    const planned = computeAttachedPlugins(snapshot, state, { pluginsBytes: baseline['plugins.txt'], loadorderBytes: baseline['loadorder.txt'],
      availableNames: availability.availableNames, forcedEnabledNames: adapter.forcedEnabledNames });
    const metadata = state.inventory.filter(mod => mod.role === 'mod').map(mod => {
      const dir = path.join(config.modsDir, mod.name), file = path.join(dir, 'meta.ini'), stat = fs.lstatSync(dir, { bigint: true });
      return [file, digest(readMaybe(file)), dir, String(stat.ino), String(stat.birthtimeNs)];
    });
    const inventoryNames = () => fs.readdirSync(config.modsDir).sort();
    const originalNames = JSON.stringify(inventoryNames());
    const modHash = digest(capture.rawFiles['modlist.txt']);
    const verify = () => {
      this.verifyAdapter(config, adapter, iniHash);
      availability.verify();
      if (digest(readMaybe(path.join(config.profileDir, 'modlist.txt'))) !== modHash ||
          JSON.stringify(inventoryNames()) !== originalNames || metadata.some(([file, expected, dir, inode, birth]) => {
            const stat = fs.lstatSync(dir, { bigint: true });
            return stat.isSymbolicLink() || String(stat.ino) !== inode || String(stat.birthtimeNs) !== birth || digest(readMaybe(file)) !== expected;
          })) fail('SOURCE_CHANGED', '插件提交前 MOD 或身份变化');
      for (const name of ['loadorder.txt', 'lockedorder.txt']) if (!equal(readMaybe(path.join(config.profileDir, name)), baseline[name])) {
        fail('SOURCE_CHANGED', '插件阶段顺序配置被外部修改');
      }
    };
    await this.beforePlugin?.({ task, planned, config });
    let transaction;
    if (planned.bytes !== null) {
      transaction = await this.transaction.execute(config, snapshot.source,
        [{ name: 'plugins.txt', before: baseline['plugins.txt'], after: planned.bytes }], { beforeWrite: verify });
      validateAttachedPlugins(baseline['plugins.txt'], readMaybe(path.join(config.profileDir, 'plugins.txt')), planned.actions);
    } else {
      verify();
      if (!equal(readMaybe(path.join(config.profileDir, 'plugins.txt')), baseline['plugins.txt'])) fail('SOURCE_CHANGED', '插件配置已改变');
    }
    task.phase = planned.unfinished.length ? 'plugin-incomplete' : 'completed';
    task.pluginStage = planned.unfinished.length ? 'partial' : planned.bytes === null ? 'already-matches' : 'completed';
    task.pluginResult = { actions: planned.actions, unfinished: planned.unfinished, managed: planned.managed, notParticipating: planned.notParticipating,
      ...(transaction ? { transactionId: transaction.taskId, backupPath: transaction.backupPath } : {}) };
    this.saveTask(task);
    return { ok: planned.unfinished.length === 0, taskId: task.id, modStage: task.modStage, pluginStage: task.pluginStage,
      modResult: task.modResult,
      ...task.pluginResult, refresh };
  }
  partial(task, error) {
    task.phase = 'plugin-incomplete'; task.pluginStage = 'not-completed'; task.pluginError = errorResult(error);
    if (error.taskId) task.pluginError.transactionId = error.taskId;
    if (error.backupPath) task.pluginError.backupPath = error.backupPath;
    if (error.recoveryError) task.pluginError.recoveryError = error.recoveryError;
    this.saveTask(task);
    return { ok: false, taskId: task.id, modStage: task.modStage, modResult: task.modResult, pluginStage: 'not-completed', error: task.pluginError, refresh };
  }
  async restoreMods(input, id, options = {}) {
    if (!options || typeof options !== 'object' || Array.isArray(options)) fail('INVALID_ARGUMENT', '还原选项必须为对象');
    if (options.restorePlugins !== undefined && typeof options.restorePlugins !== 'boolean') fail('INVALID_ARGUMENT', '附带插件开关必须为布尔值');
    if (!options.restorePlugins) return this.mod.execute(input, id, options);
    const release = await this.acquireTaskLease();
    try {
      assertIdentitySettled(this.dataDir);
      const { config, snapshot } = this.snapshot(input, id);
      const task = { version: 1, id: crypto.randomUUID(), snapshotId: id, config, source: snapshot.source,
        phase: 'mod-running', modStage: 'not-completed', pluginStage: 'not-started', createdAt: new Date().toISOString() };
      const chosen = { ...options }; delete chosen.restorePlugins;
      let recorded = false;
      let result;
      try {
        result = await this.mod.execute(config, id, chosen, { withPlugins: true,
          preflight: (saved, state, layout, raw) => {
            const targets = collectAttachedTargets(saved, state, { requireEnabled: false });
            task.targetSignature = qualification(saved, state, targets);
            // Validate conditional plugin actions against the calculated post-MOD state
            // before changing MOD configuration; the actual stage still rescans afterwards.
            const byId = new Map(state.mods.map(mod => [mod.uuid, mod]));
            const predicted = { ...state, mods: [...layout.groups.flatMap(group => group.mods), ...layout.top.mods]
              // Preflight reads the existing directories. Actual plugin qualification
              // is captured again after the MOD transaction commits its final names.
              .map(row => ({ ...byId.get(row.uuid), ...row, name: byId.get(row.uuid)?.name || row.name })) };
            const currentAdapter = this.adapter(state.config), availability = captureAvailability(predicted, currentAdapter);
            if (raw['plugins.txt'] !== null && currentAdapter.writeEncodings &&
                !currentAdapter.writeEncodings.includes(textBytes(raw['plugins.txt']).encoding)) fail('ATTACHED_FORMAT_UNSUPPORTED', '目标插件编码尚未适配');
            const preflightPlan = computeAttachedPlugins(saved, predicted, { pluginsBytes: raw['plugins.txt'], loadorderBytes: raw['loadorder.txt'],
              availableNames: availability.availableNames, forcedEnabledNames: currentAdapter.forcedEnabledNames });
            task.initialActions = preflightPlan.actions; task.initialUnfinished = preflightPlan.unfinished;
            availability.verify();
          },
          onBaseline: raw => { task.initialPlugins = Object.fromEntries(PLUGIN_FILES.map(name => [name, encode(raw[name])])); },
          onPlanned: (record, noop) => {
            task.modHash = record.afterHash; task.modTaskId = noop ? null : record.id; this.saveTask(task); recorded = true;
          } });
      } catch (error) {
        if (recorded) { task.phase = 'mod-failed'; task.modError = errorResult(error); this.saveTask(task); }
        throw error;
      }
      task.modStage = result.modStage; task.phase = 'plugin-pending'; task.modResult = result; this.saveTask(task);
      try { await this.afterMod?.({ task, config }); return await this.pluginStage(task); }
      catch (error) { return this.partial(task, error); }
    } finally { await release(); }
  }
  async continueAttached(id) {
    const release = await this.acquireTaskLease();
    try {
      assertIdentitySettled(this.dataDir);
      const task = this.readTask(id);
      if (task.phase === 'ended') fail('ATTACHED_TASK_ENDED', '这次插件恢复已结束，请重新选择 MOD备份发起新的恢复');
      if (task.phase === 'completed') return { ok: true, taskId: task.id, modStage: task.modStage, pluginStage: task.pluginStage,
        modResult: task.modResult, ...task.pluginResult, refresh };
      if (task.phase === 'mod-failed') fail('MOD_STAGE_NOT_COMPLETED', 'MOD 阶段未完成，不能继续插件阶段');
      try {
        this.currentForTask(task);
        if (task.modStage === 'not-completed') task.modStage = task.modTaskId ? 'completed' : 'already-matches';
        return await this.pluginStage(task);
      } catch (error) { return this.partial(task, error); }
    } finally { await release(); }
  }
  async endAttached(id, confirmed) {
    if (confirmed !== true) fail('CONFIRMATION_REQUIRED', '结束后续插件恢复必须明确确认');
    const release = await this.acquireTaskLease();
    try {
      assertIdentitySettled(this.dataDir);
      return this.endTask(this.readTask(id));
    } finally { await release(); }
  }
  // Callers hold the task lease and have checked the disk transaction boundary.
  endTask(task) {
    if (!['ended', 'completed', 'mod-running', 'mod-failed', 'plugin-pending', 'plugin-incomplete'].includes(task.phase)) {
      fail('ATTACHED_TASK_INVALID', '附带恢复任务状态无法确认，请保留记录供排查');
    }
    if (!['ended', 'completed'].includes(task.phase)) {
      task.phase = 'ended'; task.endedAt = new Date().toISOString();
      // Ending updates the app record even when its former source folders have moved.
      this.safe({ ...task.config, profileDir: path.join(task.config.profilesDir, task.config.profile) });
      this.publishTask(task);
    }
    return { ok: true, taskId: task.id, ended: task.phase === 'ended',
      message: task.phase === 'ended' ? '已结束后续插件恢复，并保留已执行的恢复结果与操作记录。' : '这次插件恢复已完成。' };
  }
}
