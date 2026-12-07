import fs from 'node:fs';
import path from 'node:path';
import { ElderEchoError, fail } from './errors.mjs';
import { captureSource, hash, modRole } from './mo2.mjs';
import { sameSource, sourceConfig, pathKey, validPersonalPrefix } from './source.mjs';
import { uuidMeta, validUuid } from './text.mjs';
import { SnapshotStore } from './snapshots.mjs';
import { UuidRegistry, readRegistryValues } from './uuid-registry.mjs';
import { IdentityManager } from './identity.mjs';
import { identitySetup } from './identity-setup.mjs';
import { defaultDataDir, assertDataOutsideSource, atomicJson } from './app-data.mjs';
import { pendingIds, lockPath, journalRoot, assertIdentitySettled } from './identity-journal.mjs';
import { ModRestoreManager } from './mod-restore.mjs';
import { PluginRestoreManager } from './plugin-restore.mjs';
import { importLockPath } from './transfer-import-state.mjs';

const configFields = ['instanceDir', 'modsDir', 'profilesDir', 'profile', 'res'];
const savedConfig = config => Object.fromEntries(configFields.map(key => [key, config[key]]));
const registryError = error => error.code === 'REGISTRY_UNAVAILABLE' ? error :
  new ElderEchoError('REGISTRY_UNAVAILABLE', '无法完成 UUID 黑名单同步，已停止新 UUID 签发', { cause: error.message });

export class ElderEchoService {
  constructor(dataDir = defaultDataDir(), options = {}) {
    this.dataDir = path.resolve(dataDir);
    this.catalogFile = path.join(this.dataDir, 'source-configs.json');
    this.store = options.store || new SnapshotStore(this.dataDir);
    this.registry = options.registry || null;
    this.registryOverride = options.registry;
    this.registries = new Map();
    this.identity = options.identity || new IdentityManager(this.dataDir, {
      ...options.identityOptions, registry: this.registry, store: this.store,
      registryFor: config => this.registryFor(config),
      synchronize: (state, registry) => this.syncManaged(state, registry)
    });
    this.modRestore = options.modRestore || new ModRestoreManager(this.dataDir, { ...options.modRestoreOptions, store: this.store });
    this.plugins = options.plugins || new PluginRestoreManager(this.dataDir, { ...options.pluginOptions, store: this.store, modRestore: this.modRestore });
    this.initialization = null;
    this.managedSignatures = new Map();
  }

  registryFor(config) {
    if (this.registryOverride) return this.registryOverride;
    const key = pathKey(config.instanceDir);
    const directory = path.join(config.instanceDir, 'ElderEcho');
    for (const source of [config.modsDir, config.profilesDir, config.profileDir]) {
      if (pathKey(directory) === pathKey(source) || pathKey(directory).startsWith(pathKey(source) + path.sep)) {
        fail('REGISTRY_UNAVAILABLE', '识别码记录位置不能位于 MOD 或 Profile 目录内');
      }
    }
    if (!this.registries.has(key)) {
      const verify = () => {
        if (pathKey(fs.realpathSync.native(config.instanceDir)) !== key) fail('REGISTRY_UNAVAILABLE', '整合包目录已变化，请重新读取来源');
        try { fs.mkdirSync(directory); } catch (error) { if (error.code !== 'EEXIST') throw error; }
        const stat = fs.lstatSync(directory);
        if (!stat.isDirectory() || stat.isSymbolicLink() || pathKey(fs.realpathSync.native(directory)) !== pathKey(directory)) {
          fail('REGISTRY_UNAVAILABLE', '整合包的 ElderEcho 记录目录不能是链接或其他文件');
        }
      };
      this.registries.set(key, new UuidRegistry(directory, { beforeOpen: verify }));
    }
    this.registry = this.registries.get(key);
    return this.registry;
  }

  async legacyUuidValues() {
    const roots = [this.dataDir];
    try {
      const marker = JSON.parse(fs.readFileSync(path.join(this.dataDir, 'portable-migration.json'), 'utf8'));
      if (marker.completed === true && typeof marker.legacyDataDir === 'string' && path.isAbsolute(marker.legacyDataDir)) roots.push(marker.legacyDataDir);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const values = new Set();
    for (const root of new Set(roots)) for (const uuid of await readRegistryValues(path.join(root, 'uuid-blacklist.sqlite'))) values.add(uuid);
    return values;
  }

  initialize() {
    if (!this.initialization) this.initialization = Promise.resolve().then(() => this.identity.recoverAll())
      .catch(error => ({ pending: true, errors: [{ code: error.code || 'RECOVERY_REQUIRED', message: error.message }] }));
    return this.initialization;
  }

  assertOutside(config) {
    const resolved = { ...config };
    for (const key of ['instanceDir', 'modsDir', 'profilesDir', 'profileDir']) {
      try { resolved[key] = fs.realpathSync.native(config[key]); }
      catch (error) {
        if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code)) throw error;
      }
    }
    for (const destination of [this.dataDir, ...(this.registryOverride ? [this.registryOverride.file] : []), this.catalogFile, journalRoot(this.dataDir), lockPath(this.dataDir)]) {
      assertDataOutsideSource(destination, resolved);
    }
  }

  readCatalog() {
    let value;
    try { value = JSON.parse(fs.readFileSync(this.catalogFile, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    if (!value || !Array.isArray(value.sources)) throw new Error('受管来源清单格式无效');
    return value.sources.map(config => {
      if (!config || Object.keys(config).sort().join(',') !== [...configFields].sort().join(',') ||
          configFields.some(key => typeof config[key] !== 'string' || !config[key]) ||
          ['instanceDir', 'modsDir', 'profilesDir'].some(key => !path.isAbsolute(config[key])) ||
          !validPersonalPrefix(config.res) || /[\\/\0:\r\n]/.test(config.profile) ||
          ['.', '..'].includes(config.profile)) throw new Error('受管来源配置无效');
      return savedConfig(config);
    });
  }

  async syncManaged(state, boundRegistry) {
    try {
      const current = state.config;
      const registry = boundRegistry || this.registryFor(current);
      this.assertOutside(current);
      const catalog = this.readCatalog(), byMods = new Map(catalog.map(config => [pathKey(config.modsDir), config]));
      byMods.set(pathKey(current.modsDir), savedConfig(current));
      const sources = [...byMods.values()].sort((a, b) => pathKey(a.modsDir).localeCompare(pathKey(b.modsDir)));
      // Check every known source before any catalog or SQLite write, including independently placed MOD roots.
      const localSources = this.registryOverride ? sources : sources.filter(config => pathKey(config.instanceDir) === pathKey(current.instanceDir));
      for (const config of localSources) this.assertOutside({ ...config, profileDir: path.join(config.profilesDir, config.profile) });
      const uuids = this.registryOverride ? new Set() : await this.legacyUuidValues(), signatures = [], skipped = [];
      for (const config of localSources) {
        let inventory;
        if (pathKey(config.modsDir) === pathKey(current.modsDir)) {
          if (state.inventory.some(mod => mod.role === 'unavailable') ||
              state.issues.some(issue => issue.code === 'IDENTITY_READ_FAILED')) {
            throw new Error('当前 MOD 身份未能完整读取，不能同步 UUID 黑名单');
          }
          inventory = state.inventory.filter(mod => mod.role === 'mod');
        } else {
          let entries;
          try { entries = fs.readdirSync(config.modsDir, { withFileTypes: true }); }
          catch (error) {
            if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code)) throw error;
            skipped.push({ modsDir: config.modsDir, code: error.code, message: '受管 MOD 目录当前不可访问，已跳过' });
            signatures.push([pathKey(config.modsDir), 'unavailable']);
            continue;
          }
          inventory = [];
          for (const entry of entries) {
            if (modRole(entry.name) !== 'mod') continue;
            if (entry.isSymbolicLink()) throw new Error('受管 MOD 子目录链接无法可靠检查身份：' + entry.name);
            if (!entry.isDirectory()) continue;
            const file = path.join(config.modsDir, entry.name, 'meta.ini');
            let bytes;
            try { bytes = fs.readFileSync(file); }
            catch (error) { if (error.code !== 'ENOENT') throw error; bytes = null; }
            let meta;
            try { meta = uuidMeta(bytes); }
            catch (error) {
              if (error.code !== 'ENCODING') throw error;
              meta = { uuid: null };
            }
            inventory.push({ name: entry.name, uuid: meta.uuid });
          }
        }
        const names = inventory.map(mod => mod.name).sort();
        const valid = [...new Set(inventory.map(mod => mod.uuid).filter(validUuid).map(uuid => uuid.toLowerCase()))].sort();
        for (const uuid of valid) uuids.add(uuid);
        signatures.push([pathKey(config.modsDir), names, valid]);
      }
      if (JSON.stringify(catalog) !== JSON.stringify(sources)) atomicJson(this.catalogFile, { sources });
      const signature = hash(Buffer.from(JSON.stringify([localSources, signatures, [...uuids].sort()])));
      const result = await registry.sync(uuids, { force: signature !== this.managedSignatures.get(registry.file) });
      this.managedSignatures.set(registry.file, signature);
      return { ok: true, ...result, skipped };
    } catch (error) { throw registryError(error); }
  }

  async scan(input) {
    const config = sourceConfig(input);
    for (const destination of [this.dataDir, journalRoot(this.dataDir), lockPath(this.dataDir)]) assertDataOutsideSource(destination, config);
    await this.initialize();
    const state = captureSource(config).result;
    state.identitySetup = identitySetup(state);
    if (fs.existsSync(importLockPath(this.dataDir))) {
      state.canBackup = false;
      state.blacklist = { ok: false, code: 'TRANSFER_IMPORT_PENDING', message: '个人 MOD 导入尚未完成，请在迁移窗口查看任务与记录' };
      return state;
    }
    if (fs.existsSync(lockPath(this.dataDir)) || pendingIds(this.dataDir).length ||
        this.modRestore.pending().locked || this.modRestore.pending().pending.length || this.plugins.transaction.pending().pending.length) {
      state.canBackup = false;
      state.blacklist = { ok: false, code: fs.existsSync(lockPath(this.dataDir)) || pendingIds(this.dataDir).length ? 'IDENTITY_PENDING' :
        this.plugins.transaction.pending().pending.length ? 'PLUGIN_RESTORE_PENDING' : 'MOD_RESTORE_PENDING',
        message: '存在进行中或未处理的身份／还原操作，UUID 黑名单同步已延后' };
      return state;
    }
    try { state.blacklist = await this.syncManaged(state); }
    catch (error) { state.blacklist = { ok: false, code: error.code, message: error.message }; }
    return state;
  }

  async backup(input, name) {
    const state = await this.scan(input);
    assertIdentitySettled(this.dataDir);
    if (!state.canBackup) fail('BACKUP_BLOCKED', '来源存在待处理问题，未创建备份', state.issues);
    return this.store.create(input, name);
  }

  async manageBackup(input, id, { action, name, digest }) {
    await this.initialize();
    const release = await this.plugins.acquireTaskLease();
    let endedTasks = 0;
    try {
      assertIdentitySettled(this.dataDir);
      if (action === 'rename') return this.store.rename(input, id, name, digest);
      if (action === 'delete') return this.store.remove(input, id, digest, { beforeRemove: (config, source) => {
        const tasks = this.plugins.tasks().filter(task => task.snapshotId === id &&
          ['mod-running', 'mod-failed', 'plugin-pending', 'plugin-incomplete'].includes(task.phase))
          .map(item => this.plugins.readTask(item.id)).filter(task => sameSource(task.source, source));
        for (const task of tasks) this.plugins.safe({ ...task.config, profileDir: config.profileDir });
        for (const task of tasks) {
          this.plugins.endTask(task); endedTasks++;
        }
      } });
      fail('INVALID_ARGUMENT', '备份操作无效');
    } catch (error) {
      if (endedTasks) error.details = { cause: error.details, endedAttachedTasks: endedTasks,
        message: `已结束 ${endedTasks} 项关联待续恢复，备份删除未完成，请重试。` };
      throw error;
    } finally { await release(); }
  }

  async prepareIdentity(source, request) {
    const config=sourceConfig(source);
    assertDataOutsideSource(this.dataDir, config);
    this.registryFor(config);
    await this.initialize();
    return this.identity.prepare(source, request);
  }

  async executeIdentity(planId, options) {
    await this.initialize();
    return this.identity.execute(planId, options);
  }

  async restoreMods(source, id, options) {
    assertDataOutsideSource(this.dataDir, sourceConfig(source));
    await this.initialize();
    return this.plugins.restoreMods(source, id, options);
  }

  async restorePlugins(source, id) {
    assertDataOutsideSource(this.dataDir, sourceConfig(source)); await this.initialize();
    return this.plugins.restoreIndependent(source, id);
  }
  async continuePlugins(id) { await this.initialize(); return this.plugins.continueAttached(id); }
  async endPlugins(id, confirmed) { await this.initialize(); return this.plugins.endAttached(id, confirmed); }
}
