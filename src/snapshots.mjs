import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fail } from './errors.mjs';
import { captureSource, hash, nameKey } from './mo2.mjs';
import { bindSource, sourceConfig, sameSource, pathKey } from './source.mjs';
import { validUuid } from './text.mjs';
import { defaultDataDir, assertDataOutsideSource, renameReplacing } from './app-data.mjs';
import { assertIdentitySettled } from './identity-journal.mjs';
export { defaultDataDir } from './app-data.mjs';

export const backupVersion = record => hash(Buffer.from(JSON.stringify([path.basename(record.file), hash(record.bytes)])));

// The name is presentation; the UUID inside the envelope remains its identity.
function filenameStem(name) {
  let stem = name.trim().replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_').replace(/[ .]+$/g, '');
  if (!stem || stem.startsWith('.pending-')) stem = '_' + stem;
  if (/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(stem)) stem = '_' + stem;
  // Leave room for the extension and collision suffix on supported filesystems.
  const characters = Array.from(stem);
  while (Buffer.byteLength(characters.join('')) > 180) characters.pop();
  return characters.join('').replace(/[ .]+$/g, '') || '备份';
}

export function validateSnapshot(snapshot) {
  const require = (condition, message) => { if (!condition) fail('SNAPSHOT_INVALID', message); };
  require(snapshot?.schemaVersion === 1 && validUuid(snapshot.id) &&
    typeof snapshot.name === 'string' && snapshot.name.trim() &&
    typeof snapshot.createdAt === 'string' && Number.isFinite(Date.parse(snapshot.createdAt)), '备份元数据无效');
  for (const key of ['instance', 'profile', 'mods', 'profiles']) {
    const source = snapshot.source?.[key];
    require(typeof source?.path === 'string' && source.path.length > 0 && source.fileSystem === 'NTFS' &&
      /^[0-9a-f]{16}$/.test(source.volumeSerial) && /^[0-9a-f]{32}$/.test(source.fileId) &&
      !/^0+$/.test(source.fileId) && /^\d+$/.test(source.creationTime), '来源绑定不完整');
  }
  require(snapshot.modConfig && Array.isArray(snapshot.modConfig.mods) &&
    Array.isArray(snapshot.modConfig.groups) && snapshot.modConfig.top?.kind === 'virtual-top' &&
    Array.isArray(snapshot.modConfig.top.uuids) && Array.isArray(snapshot.modConfig.special), 'MOD 快照结构不完整');
  const mods = snapshot.modConfig.mods, byUuid = new Map(), pluginStates = new Map();
  for (const mod of mods) {
    require(validUuid(mod.uuid) && !byUuid.has(mod.uuid), 'MOD UUID 无效或重复'); byUuid.set(mod.uuid, mod);
    require(typeof mod.name === 'string' && mod.name.length > 0 && mod.relativePath === mod.name &&
      ['RES', 'NRES'].includes(mod.nameClass) && typeof mod.enabled === 'boolean' &&
      (mod.separator === null || typeof mod.separator === 'string') &&
      Number.isInteger(mod.orderInGroup) && mod.orderInGroup >= 0 && Array.isArray(mod.plugins), 'MOD 字段无效');
    const names = new Set();
    for (const plugin of mod.plugins) {
      require(Object.keys(plugin).sort().join(',') === 'enabled,name' && typeof plugin.name === 'string' &&
        /\.(esp|esm|esl)$/i.test(plugin.name) && (plugin.enabled === null || typeof plugin.enabled === 'boolean'), '插件条目必须只有名称与启停');
      const key = nameKey(plugin.name);
      require(!names.has(key), '单个 MOD 中插件名称重复'); names.add(key);
      if (plugin.enabled !== null) {
        require(!pluginStates.has(key) || pluginStates.get(key) === plugin.enabled, '同名插件状态矛盾');
        pluginStates.set(key, plugin.enabled);
      }
    }
  }
  const membership = new Set(), groupNames = new Set();
  const checkGroup = (group, separator) => {
    require(Array.isArray(group.uuids), '分组顺序无效');
    group.uuids.forEach((uuid, index) => {
      require(byUuid.has(uuid) && !membership.has(uuid), '分组 MOD 引用缺失或重复'); membership.add(uuid);
      const mod = byUuid.get(uuid);
      require(mod.separator === separator && mod.orderInGroup === index, '分组归属与顺序不一致');
    });
  };
  snapshot.modConfig.groups.forEach((group, index) => {
    require(group.kind === 'separator' && typeof group.name === 'string' && group.name.endsWith('_separator') &&
      group.order === index && !groupNames.has(nameKey(group.name)), '真实分隔符字段无效');
    groupNames.add(nameKey(group.name)); checkGroup(group, group.name);
  });
  checkGroup(snapshot.modConfig.top, null);
  require(membership.size === mods.length, '有 MOD 不属于任何快照组');
  const files = snapshot.pluginConfig?.files;
  require(snapshot.pluginConfig?.captureAdapter === 'sse-profile-bytes-v1' &&
    files && Object.keys(files).sort().join(',') === 'loadorder.txt,lockedorder.txt,plugins.txt', '完整插件配置部分不完整');
  const validateFile = file => {
    require(typeof file?.present === 'boolean', '配置存在标记无效');
    if (!file.present) { require(file.bytesBase64 === null && file.sha256 === null, '缺文件不能冒充空文件'); return; }
    require(typeof file.bytesBase64 === 'string' && /^[0-9a-f]{64}$/.test(file.sha256), '配置字节记录无效');
    const bytes = Buffer.from(file.bytesBase64, 'base64');
    require(bytes.toString('base64') === file.bytesBase64 && hash(bytes) === file.sha256, '配置字节校验失败');
  };
  for (const file of Object.values(files)) validateFile(file);
  validateFile(snapshot.modConfig.modlistFile);
  require(snapshot.modConfig.modlistFile.present && Array.isArray(snapshot.warnings), 'MOD 原始配置或提示缺失');
  return snapshot;
}

export class SnapshotStore {
  constructor(dataDir = defaultDataDir()) { this.dataDir = path.resolve(dataDir); }
  config(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail('SOURCE_REQUIRED', '请先选择 MO2 路径和当前配置');
    const config = sourceConfig(input);
    assertDataOutsideSource(this.dataDir, config);
    return config;
  }
  // Browsing only reads the selected Profile's direct ElderEcho directory.
  directory(config, create = false) {
    let directory = config.profileDir;
    for (const name of ['ElderEcho']) {
      directory = path.join(directory, name);
      let stat;
      try { stat = fs.lstatSync(directory); }
      catch (error) {
        if (error.code !== 'ENOENT') throw error;
        if (!create) continue;
        try { fs.mkdirSync(directory); }
        catch (creationError) { if (creationError.code !== 'EEXIST') throw creationError; }
        stat = fs.lstatSync(directory);
      }
      if (stat && (!stat.isDirectory() || stat.isSymbolicLink() || pathKey(fs.realpathSync.native(directory)) !== pathKey(directory))) {
        fail('BACKUP_DIRECTORY_UNSAFE', 'MOD备份保存位置不能是链接或其他文件，请检查当前配置文件夹中的 ElderEcho 目录');
      }
    }
    return directory;
  }
  backupsDir(input) { return this.directory(this.config(input)); }
  profileDirectories(config) { return [this.directory(config)]; }
  catalog(config) {
    const records = [], invalid = [];
    for (const directory of this.profileDirectories(config)) {
      let names;
      try { names = fs.readdirSync(directory); }
      catch (error) { if (error.code === 'ENOENT') continue; throw error; }
      for (const name of names.sort()) {
        if (name.startsWith('.pending-') || !/\.json$/i.test(name)) continue;
        const file = path.join(directory, name);
        try { records.push({ ...this.readFile(file), file, directory }); }
        catch (error) { invalid.push({ file, directory, error }); }
      }
    }
    return { records, invalid };
  }
  records(config, id, catalog = this.catalog(config)) {
    const records = catalog.records.filter(record => record.snapshot.id === id);
    if (records.some(record => !record.bytes.equals(records[0].bytes))) {
      fail('BACKUP_ID_CONFLICT', '保存位置存在相同编号但内容不同的 MOD备份，请先处理冲突', { id });
    }
    return records;
  }
  locate(config, id) {
    const records = this.records(config, id);
    if (!records.length) fail('ENOENT', '找不到这份 MOD备份，请刷新列表');
    return { ...records[0], duplicated: records.length > 1 };
  }
  readFile(file, id) {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) fail('BACKUP_DIRECTORY_UNSAFE', 'MOD备份记录不能是链接文件');
    const bytes = fs.readFileSync(file);
    let envelope;
    try { envelope = JSON.parse(bytes.toString('utf8')); } catch { fail('SNAPSHOT_INVALID', '备份 JSON 损坏'); }
    if (!envelope?.snapshot || typeof envelope.snapshot !== 'object' ||
        !/^[0-9a-f]{64}$/.test(envelope.checksum)) fail('SNAPSHOT_INVALID', '备份封装不完整');
    if (hash(Buffer.from(JSON.stringify(envelope.snapshot))) !== envelope.checksum) fail('SNAPSHOT_INVALID', '备份完整性校验失败');
    const snapshot = validateSnapshot(envelope.snapshot);
    if (id !== undefined && snapshot.id !== id) fail('SNAPSHOT_INVALID', '备份内部 ID 与请求不一致');
    return { snapshot: { ...snapshot, name: path.basename(file).slice(0, -5) }, bytes };
  }
  linkNamed(directory, original, name, verify, current = null) {
    const stem = filenameStem(name);
    for (let number = 1; ; number++) {
      verify();
      const filename = stem + (number === 1 ? '' : ` (${number})`) + '.json';
      const destination = path.join(directory, filename);
      const occupied = fs.readdirSync(directory).find(item => item.toLowerCase() === filename.toLowerCase());
      if (occupied) {
        if (current && path.join(directory, occupied) === current) {
          if (destination !== current) renameReplacing(current, destination, verify);
          return destination;
        }
        continue;
      }
      try { fs.linkSync(original, destination); return destination; }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
  }
  publish(config, snapshot, bytes, verify) {
    verify();
    const directory = this.directory(config, true);
    const identity = fs.statSync(directory, { bigint: true });
    const checkDirectory = () => {
      this.directory(config);
      const latest = fs.statSync(directory, { bigint: true });
      if (identity.dev !== latest.dev || identity.ino !== latest.ino || identity.birthtimeNs !== latest.birthtimeNs) {
        fail('BACKUP_DIRECTORY_UNSAFE', 'MOD备份保存文件夹在写入期间被替换，请重新检查保存位置');
      }
    };
    verify();
    checkDirectory();
    const pending = path.join(directory, '.pending-' + crypto.randomUUID() + '.json');
    const checkExisting = () => {
      const records = this.records(config, snapshot.id);
      if (records.some(record => !record.bytes.equals(bytes))) {
        fail('BACKUP_ID_CONFLICT', '相同编号的 MOD备份内容不同，未覆盖现有记录', { id: snapshot.id });
      }
      if (records.length) throw Object.assign(new Error('MOD备份编号已存在'), { code: 'EEXIST' });
    };
    let fd;
    try {
      this.profileDirectories(config);
      fd = fs.openSync(pending, 'wx'); fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); fs.closeSync(fd); fd = undefined;
      verify(); checkDirectory();
      checkExisting();
      // Hard-link publication never overwrites a name collision. A crash leaves
      // either a full record or an unlisted pending file, never partial JSON.
      this.linkNamed(directory, pending, snapshot.name, () => { verify(); checkDirectory(); checkExisting(); });
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
      // A replaced directory may now point elsewhere. Leave the original
      // unlisted pending file alone rather than cleaning an unrelated path.
      let sameDirectory = false;
      try { checkDirectory(); sameDirectory = true; } catch { /* retain pending for inspection */ }
      if (sameDirectory && fs.existsSync(pending)) fs.unlinkSync(pending);
    }
  }
  create(input, name) {
    assertIdentitySettled(this.dataDir);
    if (typeof name !== 'string' || !name.trim() || name.length > 200 || /[\0\r\n]/.test(name)) {
      fail('BACKUP_NAME_INVALID', '请填写 1–200 字符的备份名称');
    }
    const config = this.config(input);
    const capture = captureSource(input), state = capture.result;
    if (!state.canBackup) fail('BACKUP_BLOCKED', '来源存在待处理问题，未创建备份', state.issues);
    const fileRecord = bytes => bytes === null ? { present: false, bytesBase64: null, sha256: null } :
      { present: true, bytesBase64: bytes.toString('base64'), sha256: hash(bytes) };
    const snapshot = validateSnapshot({ schemaVersion: 1, id: crypto.randomUUID(), name: name.trim(),
      createdAt: new Date().toISOString(), source: state.source,
      sourceDisplay: { profile: state.config.profile, game: state.game, res: state.config.res },
      modConfig: { mods: state.mods, groups: state.groups, top: state.top, special: state.special,
        modlistFile: fileRecord(capture.rawFiles['modlist.txt']) },
      pluginConfig: { captureAdapter: 'sse-profile-bytes-v1',
        files: Object.fromEntries(['plugins.txt', 'loadorder.txt', 'lockedorder.txt'].map(key => [key, fileRecord(capture.rawFiles[key])])) },
      warnings: state.issues.filter(item => item.severity === 'warning') });
    capture.verify();
    assertIdentitySettled(this.dataDir);
    const envelope = Buffer.from(JSON.stringify({ checksum: hash(Buffer.from(JSON.stringify(snapshot))), snapshot }) + '\n');
    this.publish(config, snapshot, envelope, () => { capture.verify(); assertIdentitySettled(this.dataDir); });
    return this.read(snapshot.id, input);
  }
  read(id, input) {
    return this.readRecord(id, input).snapshot;
  }
  readRecord(id, input) {
    if (!validUuid(id)) fail('BACKUP_ID_INVALID', '备份 ID 无效');
    const record = this.locate(this.config(input), id);
    if (record.duplicated) fail('BACKUP_ID_DUPLICATE', '有多份备份使用相同的内部编号，请先移走重复副本', { id });
    return record;
  }
  // Names are editable metadata; the captured configuration and source stay intact.
  edit(input, id, digest, update) {
    assertIdentitySettled(this.dataDir);
    if (!validUuid(id)) fail('BACKUP_ID_INVALID', '请选择需要操作的 MOD备份');
    if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) fail('BACKUP_CHANGED', '请刷新 MOD备份列表后重试');
    const config = this.config(input), source = bindSource(config), record = this.locate(config, id);
    if (record.duplicated) fail('BACKUP_ID_DUPLICATE', '这份 MOD备份存在多份副本，请先保留一份再修改或删除', { id });
    const { file, directory } = record;
    const identity = fs.statSync(directory, { bigint: true });
    if (backupVersion(record) !== digest) fail('BACKUP_CHANGED', '这份 MOD备份已变化，请刷新后重新操作');
    const checkDirectory = () => {
      this.profileDirectories(config);
      const latest = fs.statSync(directory, { bigint: true });
      if (!sameSource(source, bindSource(this.config(input))) || identity.dev !== latest.dev ||
          identity.ino !== latest.ino || identity.birthtimeNs !== latest.birthtimeNs) {
        fail('BACKUP_DIRECTORY_UNSAFE', 'MOD备份保存位置已变化，请重新读取');
      }
    };
    const verify = () => {
      assertIdentitySettled(this.dataDir); checkDirectory();
      const latest = this.locate(config, id);
      if (latest.duplicated) fail('BACKUP_ID_DUPLICATE', '这份 MOD备份存在多份副本，请先保留一份再修改或删除', { id });
      if (latest.file !== file || backupVersion(latest) !== digest) fail('BACKUP_CHANGED', '这份 MOD备份已变化，请刷新后重新操作');
    };
    verify();
    return update({ config, source, file, directory, record, verify, checkDirectory });
  }
  rename(input, id, name, digest) {
    if (typeof name !== 'string' || !name.trim() || name.length > 200 || /[\0\r\n]/.test(name)) {
      fail('BACKUP_NAME_INVALID', '请填写 1–200 字符的备份名称');
    }
    return this.edit(input, id, digest, ({ file, directory, record, verify, checkDirectory }) => {
      const destination = this.linkNamed(directory, file, name, verify, file);
      if (destination !== file && pathKey(destination) !== pathKey(file)) {
        try {
          assertIdentitySettled(this.dataDir); checkDirectory();
          if (!this.readFile(file, id).bytes.equals(record.bytes)) fail('BACKUP_CHANGED', '这份 MOD备份已变化，请刷新后重新操作');
          fs.unlinkSync(file);
        } catch (error) {
          try { checkDirectory(); if (this.readFile(destination, id).bytes.equals(record.bytes)) fs.unlinkSync(destination); } catch {}
          throw error;
        }
      }
      return { ok: true, id, name: path.basename(destination).slice(0, -5) };
    });
  }
  remove(input, id, digest, { beforeRemove } = {}) {
    return this.edit(input, id, digest, ({ config, source, file, record, verify }) => {
      beforeRemove?.(config, source);
      verify(); fs.unlinkSync(file);
      return { ok: true, id, name: record.snapshot.name, deleted: true };
    });
  }
  list(input) {
    return this.catalogRows(this.catalog(this.config(input)));
  }
  // A view is scoped to this one read. Never reuse it to authorize a write.
  view(input, selectedId) {
    const config = this.config(input), catalog = this.catalog(config), backups = this.catalogRows(catalog);
    const selected = backups.some(row => row.valid && row.id === selectedId)
      ? catalog.records.find(record => record.snapshot.id === selectedId).snapshot : null;
    return { backups, snapshot: selected, matches: selected ? sameSource(selected.source, bindSource(config)) : false };
  }
  catalogRows(catalog) {
    const counts = new Map();
    for (const record of catalog.records) counts.set(record.snapshot.id, (counts.get(record.snapshot.id) || 0) + 1);
    const rows = catalog.records.map(record => {
      const item = record.snapshot;
      if (counts.get(item.id) > 1) return { id: item.id, name: item.name, valid: false, code: 'BACKUP_ID_DUPLICATE',
        message: '有多份备份使用相同的内部编号，请先移走重复副本' };
      return { id: item.id, name: item.name, createdAt: item.createdAt, sourceDisplay: item.sourceDisplay,
        digest: backupVersion(record), valid: true };
    });
    for (const record of catalog.invalid) rows.push({ id: 'invalid:' + path.basename(record.file),
      name: path.basename(record.file).slice(0, -5), valid: false, code: record.error.code, message: record.error.message });
    return rows.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  }
  checkSource(id, input) {
    const snapshot = this.read(id, input);
    const current = bindSource(sourceConfig(input));
    return { matches: sameSource(snapshot.source, current), expected: snapshot.source, current };
  }
}
