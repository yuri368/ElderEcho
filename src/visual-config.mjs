import fs from 'node:fs/promises';
import syncFs from 'node:fs';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { digest, hashFile, statIdentity, sameValue, pathsOverlap } from './transfer-files.mjs';
import { atomicJson, renameReplacing, writeFlushed } from './app-data.mjs';
import { textBytes } from './text.mjs';
import { fail } from './errors.mjs';

const categories = ['enb', 'reshade', 'resources'];
const executable = /\.(?:dll|exe|com|bat|cmd|ps1|vbs|js|mjs|cjs|scr|msi|asi|sys)$/i;
const version = stat => ({ ...statIdentity(stat), size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs });
const key = value => value.toLowerCase();
const identity = value => value && { ino: value.ino, birthtimeMs: value.birthtimeMs };
const parentPaths = relative => relative.split('/').slice(0, -1).map((_, index, parts) => parts.slice(0, index + 1).join('/'));

export function visualPath(value) {
  if (typeof value !== 'string' || !value || value.includes('\\') || path.posix.isAbsolute(value)) {
    fail('VISUAL_PATH_INVALID', '画面配置需要目录内相对路径');
  }
  for (const part of value.split('/')) {
    if (!part || part === '.' || part === '..' || /[<>:"|?*\p{Cc}]/u.test(part) || /[. ]$/.test(part) ||
        /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(part) || part.toLowerCase().startsWith('.elderecho-')) {
      fail('VISUAL_PATH_INVALID', '画面配置路径包含无效 Windows 名称：' + value);
    }
  }
  return value;
}

// Inspect every existing component, including ancestors above the selected root.
async function safeAbsolute(input, { missing = false, directory = false } = {}) {
  const absolute = path.resolve(input), root = path.parse(absolute).root;
  let current = root, stat;
  for (const part of absolute.slice(root.length).split(path.sep).filter(Boolean)) {
    const names = await fs.readdir(current);
    const matches = names.filter(name => key(name) === key(part));
    if (matches.length > 1) {
      fail('VISUAL_PATH_COLLISION', '画面配置路径大小写冲突：' + absolute);
    }
    current = path.join(current, matches[0] ?? part);
    try { stat = await fs.lstat(current); }
    catch (error) { if (missing && error.code === 'ENOENT') return null; throw error; }
    if (stat.isSymbolicLink() || (key(current) !== key(absolute) && !stat.isDirectory())) {
      fail('VISUAL_PATH_UNSAFE', '画面配置路径含链接、联接或非目录祖先：' + current);
    }
  }
  stat ??= await fs.lstat(absolute);
  if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isDirectory() && !stat.isFile())) {
    fail('VISUAL_PATH_UNSAFE', '画面配置路径类型不受支持：' + absolute);
  }
  return stat;
}

async function safeEntry(root, relative, options) {
  visualPath(relative);
  return safeAbsolute(path.join(root, relative), options);
}

export async function checkVisualSource(root, relative) { return safeEntry(root, relative); }

function checkUnique(items) {
  const seen = new Map();
  for (const item of items) {
    visualPath(item.path);
    if (!categories.includes(item.category) || seen.has(key(item.path))) fail('VISUAL_MANIFEST_INVALID', '画面配置路径重复或分类无效：' + item.path);
    seen.set(key(item.path), item.path);
  }
  for (const item of items) for (const parent of parentPaths(item.path)) {
    if (seen.has(key(parent)) && seen.get(key(parent)) !== parent) fail('VISUAL_PATH_COLLISION', '画面配置祖先大小写冲突');
  }
}

// ReShade's native INI parser splits single commas and decodes doubled commas.
// Semicolons inside a value remain part of the path (ini_file.cpp, load()).
export function reshadeList(value) {
  const values = [''];
  for (let index = 0; index < value.length; index++) {
    if (value[index] !== ',') values[values.length - 1] += value[index];
    else if (value[index + 1] === ',') { values[values.length - 1] += ','; index++; }
    else values.push('');
  }
  return values.filter(Boolean);
}

export async function discoverVisualConfig({ gameDir } = {}) {
  if (typeof gameDir !== 'string' || !gameDir.trim()) fail('VISUAL_GAME_REQUIRED', '请选择游戏目录');
  gameDir = path.resolve(gameDir);
  await safeAbsolute(gameDir, { directory: true });
  gameDir = await fs.realpath(gameDir);
  const candidates = [], warnings = [], externalReferences = [], missingReferences = [], seen = new Set();
  const add = async (relative, category, reference = null) => {
    visualPath(relative);
    const stat = await safeEntry(gameDir, relative, { missing: true });
    if (!stat) { if (reference) missingReferences.push({ ...reference, path: relative }); return; }
    if (stat.isFile() && executable.test(relative)) { warnings.push('已跳过可执行组件：' + relative); return; }
    if (!seen.has(key(relative))) {
      seen.add(key(relative)); candidates.push({ path: relative, category, type: stat.isDirectory() ? 'directory' : 'file' });
    }
  };
  const names = await fs.readdir(gameDir);
  for (const name of names) {
    if (/^enb(?:local|series)\.ini$/i.test(name)) await add(name, 'enb');
    if (/^enbseries$/i.test(name)) await add(name, 'resources');
    if (/^reshade\.ini$/i.test(name)) await add(name, 'reshade');
    if (/^reshade-shaders$/i.test(name)) await add(name, 'resources');
    if (/\.ini$/i.test(name) && !/^enb(?:local|series)\.ini$/i.test(name) && !/^reshade\.ini$/i.test(name)) {
      const stat = await safeEntry(gameDir, name);
      if (stat.isFile()) {
        const text = textBytes(await fs.readFile(path.join(gameDir, name))).text;
        if (/^(?:Techniques|TechniqueSorting|PreprocessorDefinitions)=/m.test(text) || /^ReShadePreset\.ini$/i.test(name)) await add(name, 'reshade');
      }
    }
  }
  const ini = names.find(name => /^reshade\.ini$/i.test(name));
  if (ini) {
    await safeEntry(gameDir, ini);
    let section = '';
    for (const line of textBytes(await fs.readFile(path.join(gameDir, ini))).text.split(/\r\n|\n|\r/)) {
      const trimmed = line.trim();
      if (!trimmed || /^[;\/#]/.test(trimmed)) continue;
      if (trimmed.startsWith('[')) { section = trimmed.slice(1, trimmed.indexOf(']')).trim(); continue; }
      const match = /^([^=]+)=(.*)$/.exec(trimmed);
      if (!match || section !== 'GENERAL') continue;
      const name = match[1].trim();
      if (!['PresetPath', 'StartupPresetPath', 'PresetShortcutPaths', 'EffectSearchPaths', 'TextureSearchPaths'].includes(name)) continue;
      for (const raw of reshadeList(match[2].trim())) {
        const reference = { source: ini, key: name, value: raw };
        const cleaned = raw.replace(/[/\\]\*\*$/, '').replaceAll('\\', path.sep).replaceAll('/', path.sep);
        const resolved = path.resolve(gameDir, cleaned), relative = path.relative(gameDir, resolved);
        if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
          externalReferences.push(reference); continue;
        }
        try { await add(relative.split(path.sep).join('/'), /SearchPaths$/.test(name) ? 'resources' : 'reshade', reference); }
        catch (error) { warnings.push('无法纳入引用 ' + raw + '（' + error.message + '）'); }
      }
    }
  }
  if (candidates.some(item => /^enblocal\.ini$/i.test(item.path))) warnings.push('enblocal.ini 含显存、性能等机器相关设置，迁移后请核对目标机器配置');
  if (externalReferences.length) warnings.push('ReShade 存在游戏目录外引用，原文随配置保留，请在目标环境核对');
  if (missingReferences.length) warnings.push('ReShade 引用的部分资源或预设缺失');
  return { gameDir, candidates: candidates.sort((a, b) => a.path.localeCompare(b.path)), warnings, externalReferences, missingReferences };
}

export async function captureVisualExport({ gameDir, selections = [] } = {}) {
  if (!Array.isArray(selections)) fail('VISUAL_SELECTION_INVALID', '画面配置选择必须为数组');
  if (!selections.length) return null;
  const discovery = await discoverVisualConfig({ gameDir });
  gameDir = discovery.gameDir;
  checkUnique(selections);
  const directories = new Map(), files = new Map(), warnings = [...discovery.warnings];
  const visit = async (relative, category) => {
    const source = path.join(gameDir, relative), stat = await safeEntry(gameDir, relative);
    const map = stat.isDirectory() ? directories : files;
    const prior = map.get(key(relative));
    if (prior) { if (prior.path !== relative) fail('VISUAL_PATH_COLLISION', '画面配置大小写重名'); return; }
    if (stat.isFile()) {
      if (executable.test(relative)) { warnings.push('已跳过可执行组件：' + relative); return; }
      files.set(key(relative), { path: relative, category, source, identity: version(stat) });
    } else {
      const names = (await fs.readdir(source)).sort();
      directories.set(key(relative), { path: relative, category, source, identity: version(stat), names });
      for (const name of names) await visit(relative + '/' + name, category);
    }
  };
  for (const item of [...selections].sort((a, b) => a.path.length - b.path.length)) {
    for (const parent of parentPaths(item.path)) {
      if (!directories.has(key(parent))) {
        const stat = await safeEntry(gameDir, parent, { directory: true });
        directories.set(key(parent), { path: parent, category: item.category, source: path.join(gameDir, parent), identity: version(stat), names: (await fs.readdir(path.join(gameDir, parent))).sort() });
      }
    }
    await visit(item.path, item.category);
  }
  checkUnique([...directories.values(), ...files.values()]);
  return { gameDir, directories: [...directories.values()], files: [...files.values()], warnings,
    externalReferences: discovery.externalReferences, missingReferences: discovery.missingReferences };
}

export async function readVisualManifest(root, manifest) {
  if (manifest === undefined) return { files: [], directories: [] };
  if (!manifest || manifest.version !== 1 || !Array.isArray(manifest.files) || !Array.isArray(manifest.directories)) {
    fail('VISUAL_MANIFEST_INVALID', 'visualConfig 需要 version=1、files 与 directories');
  }
  checkUnique([...manifest.files, ...manifest.directories]);
  const dirs = new Set(manifest.directories.map(item => key(item.path)));
  const filePaths = new Set(manifest.files.map(item => key(item.path)));
  for (const item of [...manifest.files, ...manifest.directories]) {
    for (const parent of parentPaths(item.path)) if (!dirs.has(key(parent)) || filePaths.has(key(parent))) fail('VISUAL_MANIFEST_INVALID', '画面配置缺少目录或目录被文件占用');
    if (executable.test(item.path) && filePaths.has(key(item.path))) fail('VISUAL_MANIFEST_INVALID', '画面配置清单包含可执行组件');
    await safeEntry(path.join(root, 'visual-config'), item.path, { directory: dirs.has(key(item.path)) });
  }
  for (const item of manifest.files) {
    if (!Number.isSafeInteger(item.bytes) || item.bytes < 0 || !/^[a-f0-9]{64}$/.test(item.sha256)) fail('VISUAL_MANIFEST_INVALID', '画面配置文件缺少有效摘要或字节数');
    if (!(await safeEntry(path.join(root, 'visual-config'), item.path)).isFile()) fail('VISUAL_MANIFEST_INVALID', '画面配置文件类型不符');
  }
  return { files: manifest.files.map(({ path, category, bytes, sha256 }) => ({ path, category, bytes, sha256 })),
    directories: manifest.directories.map(({ path, category }) => ({ path, category })) };
}

async function targetState(gameDir, relative) {
  const stat = await safeEntry(gameDir, relative, { missing: true });
  if (!stat) return null;
  if (!stat.isFile()) fail('VISUAL_TARGET_CONFLICT', '目标画面文件路径被目录占用：' + relative);
  return { ...await hashFile(path.join(gameDir, relative)) };
}

async function ancestorStates(gameDir, relative) {
  const values = [];
  for (const parent of parentPaths(relative)) {
    const stat = await safeEntry(gameDir, parent, { missing: true, directory: true });
    values.push({ path: parent, version: stat ? version(stat) : null });
  }
  return values;
}

export async function previewVisualImport({ packageDir, available, visualConfig } = {}) {
  const selectedPaths = visualConfig?.selectedPaths ?? [], actions = visualConfig?.actions ?? {};
  if (!Array.isArray(selectedPaths) || !actions || typeof actions !== 'object' || Array.isArray(actions)) fail('VISUAL_SELECTION_INVALID', '画面配置选择或同名策略无效');
  const selections = [...new Set(selectedPaths.map(visualPath))].sort();
  const all = [...available.files, ...available.directories];
  for (const selected of selections) if (!all.some(item => item.path === selected)) fail('VISUAL_SELECTION_INVALID', '选择了包内不存在的画面配置：' + selected);
  for (const [relative, action] of Object.entries(actions)) {
    visualPath(relative);
    if (!available.files.some(item => item.path === relative) || !['skip', 'replace'].includes(action)) fail('VISUAL_SELECTION_INVALID', '画面配置同名策略无效');
  }
  const plan = { available, selectedPaths: selections, actions, gameDir: null, files: [], directories: [], warnings: [] };
  if (selections.length) {
    if (typeof visualConfig.gameDir !== 'string' || !visualConfig.gameDir.trim()) fail('VISUAL_GAME_REQUIRED', '请选择目标游戏目录');
    plan.gameDir = path.resolve(visualConfig.gameDir);
    plan.rootVersion = version(await safeAbsolute(plan.gameDir, { directory: true }));
    plan.gameDir = await fs.realpath(plan.gameDir);
    if (pathsOverlap(plan.gameDir, packageDir)) fail('VISUAL_PATH_UNSAFE', '目标游戏目录与导出包重叠');
    const selected = relative => selections.some(item => relative === item || relative.startsWith(item + '/'));
    for (const file of available.files.filter(item => selected(item.path))) {
      await safeEntry(path.join(packageDir, 'visual-config'), file.path);
      const source = await hashFile(path.join(packageDir, 'visual-config', file.path));
      if (source.bytes !== file.bytes || source.sha256 !== file.sha256) fail('TRANSFER_VERIFY_FAILED', '包内画面配置摘要不符：' + file.path);
      const target = await targetState(plan.gameDir, file.path);
      plan.files.push({ ...file, action: target ? actions[file.path] || 'skip' : 'add', source,
        target, ancestors: await ancestorStates(plan.gameDir, file.path) });
    }
    const selectedDirectoryPaths = available.directories.filter(item => selected(item.path)).map(item => item.path);
    const needed = new Set([...plan.files.flatMap(item => parentPaths(item.path)),
      ...selectedDirectoryPaths.flatMap(relative => parentPaths(relative))]);
    const selectedDirectories = available.directories.filter(item => selected(item.path) || needed.has(item.path))
      .sort((left, right) => left.path.split('/').length - right.path.split('/').length || left.path.localeCompare(right.path));
    for (const directory of selectedDirectories) {
      const stat = await safeEntry(plan.gameDir, directory.path, { missing: true, directory: true });
      plan.directories.push({ ...directory, target: stat ? version(stat) : null, ancestors: await ancestorStates(plan.gameDir, directory.path) });
    }
  }
  plan.token = digest(JSON.stringify(plan));
  return plan;
}

function syncGuard(root, relative) {
  const absolute = path.join(root, visualPath(relative)), parsed = path.parse(absolute);
  let current = parsed.root;
  for (const part of absolute.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
    const matches = syncFs.readdirSync(current).filter(name => key(name) === key(part));
    if (matches.length > 1) fail('VISUAL_PATH_COLLISION', '画面配置路径大小写冲突');
    current = path.join(current, matches[0] ?? part);
    let stat;
    try { stat = syncFs.lstatSync(current); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    if (stat.isSymbolicLink() || key(current) !== key(absolute) && !stat.isDirectory()) fail('VISUAL_PATH_UNSAFE', '画面配置祖先已变为链接或文件');
  }
  return syncFs.lstatSync(absolute);
}

export class VisualImportTransaction {
  constructor({ id, packageDir, plan, recordDir, signal, hooks = {} }) {
    if (!/^[a-f0-9-]{36}$/i.test(id)) fail('VISUAL_TRANSACTION_INVALID', '画面事务编号无效');
    this.id = id; this.packageDir = packageDir; this.plan = structuredClone(plan); this.recordDir = path.resolve(recordDir);
    this.signal = signal; this.hooks = hooks;
    this.journalPath = path.join(this.recordDir, 'visual-journal.json');
    this.journal = { version: 1, id, gameDir: plan.gameDir, packageDir, recordDir: this.recordDir, phase: 'new',
      files: plan.files.map(item => ({ ...item, status: item.action === 'skip' ? 'skipped' : 'pending' })), directories: [], stageDirectories: [], warnings: [], residualPaths: [] };
  }
  static async create(options) { return new VisualImportTransaction(options); }
  async save() {
    await safeAbsolute(this.recordDir, { directory: true });
    await safeAbsolute(this.journalPath, { missing: true });
    atomicJson(this.journalPath, this.journal);
  }
  summary() {
    return { state: this.journal.phase, files: this.journal.files.map(({ path, action, status }) => ({ path, action, status })),
      backupDir: path.join(this.recordDir, 'visual-before'), warnings: [...this.journal.warnings], residualPaths: [...this.journal.residualPaths] };
  }
  async checkRoot() {
    const stat = await safeAbsolute(this.journal.gameDir, { directory: true });
    if (!sameValue(statIdentity(stat), identity(this.plan.rootVersion))) fail('SOURCE_CHANGED', '目标游戏目录实体变化');
    if (this.journal.lockIdentity) {
      const lock = path.join(this.journal.gameDir, '.elderecho-visual-import.lock');
      const current = await safeAbsolute(lock);
      if (!sameValue(statIdentity(current), this.journal.lockIdentity) || digest(await fs.readFile(lock)) !== this.journal.lockHash) fail('SOURCE_CHANGED', '画面配置锁已被修改');
    }
  }
  async checkTarget(item) {
    await this.checkRoot();
    const state = await targetState(this.journal.gameDir, item.path);
    if (!sameValue(state, item.target)) fail('SOURCE_CHANGED', '目标画面配置已变化：' + item.path);
    for (const parent of item.ancestors) {
      const stat = await safeEntry(this.journal.gameDir, parent.path, { missing: true, directory: true });
      const created = this.journal.directories.find(directory => directory.path === parent.path && directory.identity);
      const expected = created?.identity || identity(parent.version);
      if (!sameValue(stat ? statIdentity(stat) : null, expected)) fail('SOURCE_CHANGED', '目标画面目录祖先已变化：' + parent.path);
    }
  }
  async stage() {
    this.signal?.throwIfAborted();
    if (!this.plan.gameDir || !this.plan.selectedPaths.length) { this.journal.phase = 'completed'; return this; }
    await safeAbsolute(this.recordDir, { directory: true });
    if (await safeAbsolute(path.join(this.plan.gameDir, '.elderecho-visual-import.lock'), { missing: true })) {
      fail('VISUAL_IMPORT_PENDING', '游戏目录已有画面配置事务或待恢复记录', { lockPath: path.join(this.plan.gameDir, '.elderecho-visual-import.lock') });
    }
    const current = await previewVisualImport({ packageDir: this.packageDir, available: this.plan.available,
      visualConfig: { gameDir: this.plan.gameDir, selectedPaths: this.plan.selectedPaths, actions: this.plan.actions } });
    if (current.token !== this.plan.token) fail('TRANSFER_PREVIEW_CHANGED', '画面配置预览已变化');
    if ([...this.plan.files, ...this.plan.directories].some(item => {
      const target = key(path.join(this.plan.gameDir, item.path)), record = key(this.recordDir);
      return target === record || target.startsWith(record + path.sep);
    })) fail('VISUAL_PATH_UNSAFE', '画面配置的目标位于本次导入记录目录内');
    this.journal.rootVersion = this.plan.rootVersion;
    this.journal.stageName = '.elderecho-visual-' + this.id;
    const stage = path.join(this.plan.gameDir, this.journal.stageName), lock = path.join(this.plan.gameDir, '.elderecho-visual-import.lock');
    this.journal.phase = 'locking';
    await this.save();
    const lockBytes = Buffer.from(JSON.stringify({ id: this.id, pid: process.pid, recordDir: this.recordDir }));
    try { writeFlushed(lock, lockBytes); }
    catch (error) { if (error.code === 'EEXIST') fail('VISUAL_IMPORT_PENDING', '游戏目录已有画面配置事务或待恢复记录', { lockPath: lock }); throw error; }
    this.journal.lockIdentity = statIdentity(await fs.lstat(lock)); this.journal.lockHash = digest(lockBytes);
    await this.save();
    await this.checkRoot();
    await fs.mkdir(stage);
    this.journal.stageIdentity = statIdentity(await fs.lstat(stage));
    await this.save();
    const active = this.journal.files.filter(item => item.action !== 'skip');
    const needed = new Set(active.flatMap(item => parentPaths(item.path)));
    for (const relative of ['payload', ...[...needed].map(item => 'payload/' + item)]) {
      await safeEntry(stage, relative, { missing: true });
      await fs.mkdir(path.join(stage, relative));
      this.journal.stageDirectories.push({ path: relative, identity: statIdentity(await safeEntry(stage, relative, { directory: true })) });
      await this.save();
    }
    for (const item of active) {
      this.signal?.throwIfAborted();
      await safeEntry(path.join(this.packageDir, 'visual-config'), item.path);
      await safeEntry(stage, 'payload/' + item.path, { missing: true });
      item.status = 'staging'; await this.save();
      const sourcePath = path.join(this.packageDir, 'visual-config', item.path), targetPath = path.join(stage, 'payload', item.path);
      const input = await fs.open(sourcePath, 'r');
      let output;
      try {
        if (!sameValue(version(await input.stat()), item.source.version)) fail('SOURCE_CHANGED', '画面来源文件已变化');
        output = await fs.open(targetPath, 'wx');
        item.stagedIdentity = statIdentity(await output.stat());
        await this.save();
        const progress = new Transform({ transform: (chunk, encoding, callback) => {
          this.hooks.onBytes?.(chunk.length, item); callback(null, chunk);
        } });
        await pipeline(input.createReadStream(), progress, output.createWriteStream({ flush: true }), { signal: this.signal });
        const source = await hashFile(sourcePath, this.signal);
        if (!sameValue(source, item.source)) fail('SOURCE_CHANGED', '复制期间画面来源文件变化');
      } finally { if (input.fd !== -1) await input.close(); if (output?.fd !== undefined && output.fd !== -1) await output.close(); }
      item.status = 'copied'; await this.save();
      await this.hooks.onStagedFile?.(item);
    }
    for (const item of this.journal.files) {
      this.signal?.throwIfAborted();
      await this.checkTarget(item);
      if (item.action === 'skip') continue;
      await safeEntry(stage, 'payload/' + item.path);
      const staged = await hashFile(path.join(stage, 'payload', item.path), this.signal);
      if (staged.sha256 !== item.sha256 || staged.bytes !== item.bytes) fail('TRANSFER_VERIFY_FAILED', '画面暂存摘要不符');
      item.stagedIdentity = identity(staged.version);
      if (item.action === 'replace') {
        const backup = path.join(this.recordDir, 'visual-before', item.path);
        await safeAbsolute(path.dirname(backup), { missing: true, directory: true });
        await fs.mkdir(path.dirname(backup), { recursive: true });
        await safeAbsolute(path.dirname(backup), { directory: true });
        await fs.copyFile(path.join(this.plan.gameDir, item.path), backup, syncFs.constants.COPYFILE_EXCL);
        const handle = await fs.open(backup, 'r+'); try { await handle.sync(); } finally { await handle.close(); }
        const saved = await hashFile(backup);
        if (saved.sha256 !== item.target.sha256 || saved.bytes !== item.target.bytes) fail('SOURCE_CHANGED', '画面原件备份校验失败');
        item.backup = { path: 'visual-before/' + item.path, bytes: saved.bytes, sha256: saved.sha256 };
        await this.checkTarget(item);
      }
      item.status = 'staged';
      await this.save();
    }
    this.journal.phase = 'staged'; await this.save();
    return this;
  }
  async preflight() {
    await this.checkRoot();
    for (const item of this.journal.files) {
      await this.checkTarget(item);
      if (item.action === 'skip') continue;
      const staged = path.join(this.plan.gameDir, this.journal.stageName, 'payload', item.path);
      await safeAbsolute(staged);
      const content = await hashFile(staged);
      if (content.sha256 !== item.sha256 || !sameValue(identity(content.version), item.stagedIdentity)) fail('SOURCE_CHANGED', '画面暂存文件已变化');
      if (item.backup) {
        const backup = path.join(this.recordDir, item.backup.path);
        await safeAbsolute(backup);
        const bytes = await hashFile(backup);
        if (bytes.sha256 !== item.backup.sha256 || bytes.bytes !== item.backup.bytes) fail('SOURCE_CHANGED', '画面原件副本已变化');
      }
    }
    for (const directory of this.plan.directories) {
      const current = await safeEntry(this.plan.gameDir, directory.path, { missing: true, directory: true });
      if (!sameValue(current ? statIdentity(current) : null, identity(directory.target))) fail('SOURCE_CHANGED', '目标画面目录已变化');
    }
  }
  async publish() {
    if (this.journal.phase === 'completed') return this.summary();
    await this.preflight();
    this.journal.phase = 'publishing'; await this.save();
    for (const directory of this.plan.directories) {
      await this.checkRoot();
      const stat = await safeEntry(this.plan.gameDir, directory.path, { missing: true, directory: true });
      if (!stat) {
        const entry = { path: directory.path, status: 'creating' };
        this.journal.directories.push(entry); await this.save();
        await fs.mkdir(path.join(this.plan.gameDir, directory.path));
        entry.identity = statIdentity(await safeEntry(this.plan.gameDir, directory.path, { directory: true }));
        entry.status = 'created'; await this.save();
      } else if (!directory.target || !sameValue(statIdentity(stat), identity(directory.target))) fail('SOURCE_CHANGED', '目标画面目录已变化');
    }
    for (const item of this.journal.files.filter(item => item.action !== 'skip')) {
      await this.checkTarget(item);
      const staged = path.join(this.plan.gameDir, this.journal.stageName, 'payload', item.path);
      await safeAbsolute(staged);
      const content = await hashFile(staged);
      if (content.sha256 !== item.sha256 || !sameValue(identity(content.version), item.stagedIdentity)) fail('SOURCE_CHANGED', '画面暂存文件已变化');
      item.status = 'publishing'; await this.save();
      await this.hooks.beforePublish?.(item);
      const target = path.join(this.plan.gameDir, item.path);
      const guard = () => {
        const stat = syncGuard(this.plan.gameDir, item.path);
        const actual = stat ? { bytes: stat.size, sha256: digest(syncFs.readFileSync(target)), version: version(stat) } : null;
        if (!sameValue(actual, item.target)) fail('SOURCE_CHANGED', '发布前画面目标变化：' + item.path);
      };
      guard();
      if (item.action === 'add') { await fs.link(staged, target); await fs.unlink(staged); }
      else renameReplacing(staged, target, guard);
      item.status = 'published'; await this.save();
      await this.hooks.afterPublish?.(item);
    }
    this.journal.phase = 'completed'; await this.save();
    return this.summary();
  }
  async rollback() {
    if (!this.journal.gameDir || !this.journal.lockIdentity) return this.summary();
    await this.checkRoot();
    for (const item of [...this.journal.files].reverse().filter(item => ['publishing', 'published', 'rolling-back'].includes(item.status))) {
      const target = path.join(this.journal.gameDir, item.path);
      const current = await targetState(this.journal.gameDir, item.path);
      if (item.action === 'add' && current === null || item.target && current?.sha256 === item.target.sha256 && current.bytes === item.target.bytes) {
        item.status = 'rolled-back'; await this.save(); continue;
      }
      if (!current || current.sha256 !== item.sha256 || current.bytes !== item.bytes || !sameValue(identity(current.version), item.stagedIdentity)) {
        this.journal.residualPaths.push(target); this.journal.warnings.push('画面文件已被外部修改，保留：' + target); continue;
      }
      item.status = 'rolling-back'; await this.save();
      if (item.action === 'add') await fs.unlink(target);
      else {
        const backup = path.join(this.recordDir, item.backup.path);
        await safeAbsolute(backup);
        const bytes = await hashFile(backup);
        if (bytes.sha256 !== item.backup.sha256 || bytes.bytes !== item.backup.bytes) fail('VISUAL_RECOVERY_BLOCKED', '画面原件副本已变化');
        const restore = path.join(this.journal.gameDir, this.journal.stageName, 'restore-' + this.journal.files.indexOf(item));
        await safeAbsolute(path.dirname(restore), { directory: true });
        item.restoreName = path.basename(restore); await this.save();
        try { writeFlushed(restore, await fs.readFile(backup)); }
        catch (error) { if (error.code !== 'EEXIST' || (await hashFile(restore)).sha256 !== item.backup.sha256) throw error; }
        renameReplacing(restore, target, () => {
          const stat = syncGuard(this.journal.gameDir, item.path);
          if (!stat || !sameValue(statIdentity(stat), item.stagedIdentity) || digest(syncFs.readFileSync(target)) !== item.sha256) fail('VISUAL_RECOVERY_BLOCKED', '回滚前画面文件已变化');
        });
      }
      item.status = 'rolled-back'; await this.save();
    }
    for (const entry of [...this.journal.directories].reverse()) {
      const stat = await safeEntry(this.journal.gameDir, entry.path, { missing: true, directory: true });
      if (!stat) continue;
      if (!entry.identity || !sameValue(statIdentity(stat), entry.identity)) {
        this.journal.residualPaths.push(path.join(this.journal.gameDir, entry.path)); continue;
      }
      try { await fs.rmdir(path.join(this.journal.gameDir, entry.path)); }
      catch (error) { if (!['ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error; }
    }
    this.journal.phase = this.journal.residualPaths.length ? 'blocked' : 'rolled-back'; await this.save();
    return this.summary();
  }
  async cleanup() {
    if (!this.journal.lockIdentity) return this.summary();
    await this.checkRoot();
    if (this.journal.residualPaths.length) return this.summary();
    const stage = path.join(this.journal.gameDir, this.journal.stageName);
    const stat = await safeAbsolute(stage, { missing: true, directory: true });
    if (stat) {
      if (!sameValue(statIdentity(stat), this.journal.stageIdentity)) fail('VISUAL_RECOVERY_BLOCKED', '画面暂存目录归属变化');
      // A replacement stage must never be recursively removed. Inspect all descendants.
      const walk = async (directory, relative = '') => { for (const name of await fs.readdir(directory)) {
        const file = path.join(directory, name), child = await safeAbsolute(file), current = relative ? relative + '/' + name : name;
        if (child.isDirectory()) {
          const expected = this.journal.stageDirectories.find(item => item.path === current);
          if (!expected || !sameValue(statIdentity(child), expected.identity)) fail('VISUAL_RECOVERY_BLOCKED', '画面暂存子目录被替换');
          await walk(file, current);
        } else {
          const item = this.journal.files.find(item => current === 'payload/' + item.path || current === item.restoreName);
          const expectedHash = current === item?.restoreName ? item.backup?.sha256 : item?.sha256;
          const ownIdentity = current === item?.restoreName ? true : item?.stagedIdentity && sameValue(statIdentity(child), item.stagedIdentity);
          if (!item || !ownIdentity) fail('VISUAL_RECOVERY_BLOCKED', '画面暂存文件被替换');
          const content = await hashFile(file);
          if (content.sha256 !== expectedHash) {
            // A cancelled stream may have written an owned prefix. Verify that prefix
            // against the unchanged source before removing an incomplete file.
            if (item.status !== 'staging' || !this.packageDir || content.bytes > item.bytes) fail('VISUAL_RECOVERY_BLOCKED', '画面暂存文件内容变化');
            const sourcePath = path.join(this.packageDir, 'visual-config', item.path);
            await safeAbsolute(sourcePath);
            const source = await hashFile(sourcePath);
            if (source.sha256 !== item.sha256) fail('VISUAL_RECOVERY_BLOCKED', '画面来源已变化，保留未完成暂存文件');
            const hash = crypto.createHash('sha256');
            if (content.bytes) await pipeline(createReadStream(sourcePath, { start: 0, end: content.bytes - 1 }),
              new Transform({ transform(chunk, encoding, callback) { hash.update(chunk); callback(); } }));
            if (hash.digest('hex') !== content.sha256) fail('VISUAL_RECOVERY_BLOCKED', '画面暂存前缀内容变化');
          }
        }
      } };
      await walk(stage);
      await fs.rm(stage, { recursive: true });
    }
    await this.checkRoot();
    await fs.unlink(path.join(this.journal.gameDir, '.elderecho-visual-import.lock'));
    this.journal.cleaned = true; await this.save();
    return this.summary();
  }
  static async recover({ recordDir }) {
    recordDir = path.resolve(recordDir);
    const journalPath = path.join(recordDir, 'visual-journal.json');
    if (!(await safeAbsolute(journalPath, { missing: true }))) return null;
    const journal = JSON.parse(await fs.readFile(journalPath, 'utf8'));
    if (journal.version !== 1 || journal.recordDir !== recordDir || !/^[a-f0-9-]{36}$/i.test(journal.id) ||
        journal.stageName !== '.elderecho-visual-' + journal.id || !Array.isArray(journal.files) || !Array.isArray(journal.directories)) fail('VISUAL_RECOVERY_BLOCKED', '画面恢复日志无效');
    for (const item of journal.files) {
      visualPath(item.path);
      if (!['add', 'skip', 'replace'].includes(item.action) || !/^[a-f0-9]{64}$/.test(item.sha256) ||
          item.backup && item.backup.path !== 'visual-before/' + item.path) fail('VISUAL_RECOVERY_BLOCKED', '画面恢复文件记录无效');
    }
    journal.directories.forEach(item => visualPath(item.path));
    if (journal.cleaned) return { state: journal.phase, files: journal.files, backupDir: path.join(recordDir, 'visual-before'), warnings: journal.warnings, residualPaths: journal.residualPaths };
    const txn = new VisualImportTransaction({ id: journal.id, recordDir, plan: { gameDir: journal.gameDir,
      rootVersion: journal.rootVersion, files: journal.files }, packageDir: journal.packageDir });
    txn.journal = journal;
    const lockPath = path.join(journal.gameDir, '.elderecho-visual-import.lock');
    const lockStat = await safeAbsolute(lockPath, { missing: true });
    if (!lockStat) {
      if (['completed', 'rolled-back'].includes(journal.phase) && !(await safeAbsolute(path.join(journal.gameDir, journal.stageName), { missing: true }))) {
        journal.cleaned = true; await txn.save(); return txn.summary();
      }
      if (journal.phase === 'locking' && !journal.lockIdentity) { journal.phase = 'rolled-back'; journal.cleaned = true; await txn.save(); return txn.summary(); }
      fail('VISUAL_RECOVERY_BLOCKED', '画面事务锁缺失，需要核对记录');
    }
    if (!journal.lockIdentity) {
      const bytes = await fs.readFile(lockPath), value = JSON.parse(bytes);
      if (value.id !== journal.id || value.recordDir !== recordDir) fail('VISUAL_RECOVERY_BLOCKED', '画面事务锁归属无效');
      journal.lockIdentity = statIdentity(lockStat); journal.lockHash = digest(bytes); await txn.save();
    }
    if (journal.phase !== 'completed') await txn.rollback();
    await txn.cleanup();
    return txn.summary();
  }
}
