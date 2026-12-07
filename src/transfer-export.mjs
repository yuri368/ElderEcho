import fs from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { captureSource } from './mo2.mjs';
import { previewExport } from './transfer-preview.mjs';
import { child, pathKey } from './source.mjs';
import { fail } from './errors.mjs';
import { captureVisualExport, checkVisualSource } from './visual-config.mjs';

import { exportRules } from './project-rules.mjs';

const publishHelper = fileURLToPath(new URL('./native/Publish-Export.ps1', import.meta.url));
const profileNames = ['modlist.txt', 'plugins.txt', 'loadorder.txt', 'lockedorder.txt'];
const reservedNames = ['mods', 'profiles', 'export.json'];
const clone = value => value === null ? null : structuredClone(value);
const relativeName = value => value.split(path.sep).join('/');
// Windows path lstat reports dev=0 while handle fstat reports the volume serial.
// Compare file index and creation time consistently across both APIs.
const snapshot = stat => ({ ino: stat.ino, birthtimeMs: stat.birthtimeMs,
  size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs });
const sameStat = (left, right) => Object.keys(left).every(key => left[key] === right[key]);
const overlaps = (left, right) => {
  const a = pathKey(left), b = pathKey(right);
  const contains = (root, candidate) => {
    const relative = path.relative(root, candidate);
    return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
  };
  return contains(a, b) || contains(b, a);
};

// Resolve existing ancestors as well, including a junction above a new destination.
async function canonicalDestination(input) {
  if (typeof input !== 'string' || !input.trim()) fail('TRANSFER_DESTINATION_REQUIRED', '请选择导出目录');
  let current = path.resolve(input);
  const missing = [];
  for (;;) {
    try {
      const actual = await fs.realpath(current);
      if (!(await fs.stat(actual)).isDirectory()) fail('TRANSFER_DESTINATION_INVALID', '导出目录路径被文件占用');
      return path.join(actual, ...missing.reverse());
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const parent = path.dirname(current);
      if (parent === current) throw error;
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

async function requireUnused(destination, visual = false, rules = false) {
  const entries = await fs.readdir(destination);
  const names = [...reservedNames, ...(visual ? ['visual-config'] : []), ...(rules ? ['agents.md'] : [])];
  const occupied = entries.find(name => names.some(reserved => name.toLowerCase() === reserved));
  if (occupied) fail('TRANSFER_DESTINATION_CONFLICT', '导出目录已有同名内容：' + occupied, { path: path.join(destination, occupied) });
}

async function ordinary(file, directory = false) {
  const stat = await fs.lstat(file);
  if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile())) {
    fail('TRANSFER_CONTENT_UNSUPPORTED', '无法导出链接、目录联接或特殊文件：' + file, { path: file });
  }
  return stat;
}

async function publish(source, destination, kind) {
  const worker = spawn('pwsh.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', publishHelper],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let output = '', errors = '';
  worker.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
  worker.stderr.setEncoding('utf8').on('data', chunk => { errors += chunk; });
  worker.stdin.on('error', () => {});
  worker.stdin.end(JSON.stringify({ source, destination, kind }));
  const code = await new Promise((resolve, reject) => {
    worker.once('error', reject);
    worker.once('exit', resolve);
  });
  let result;
  try { result = JSON.parse(output.replace(/^\uFEFF/, '')); } catch {}
  if (code !== 0 || !result?.ok) {
    fail('TRANSFER_PUBLISH_FAILED', '导出发布失败，目标现有内容保持原样', {
      path: destination, reason: result?.message || errors.trim() || '发布进程未返回结果'
    });
  }
}

export class TransferExportManager {
  #job = null;
  #run = null;
  #controller = null;
  #finished = new Map();
  #hooks;

  // Hooks are constructor-only seams used by synthetic fixture tests.
  constructor(hooks = {}) { this.#hooks = hooks; }
  get busy() { return this.#job?.busy === true; }
  status(id) {
    if (!id || id === this.#job?.id) return clone(this.#job);
    return clone(this.#finished.get(id) ?? null);
  }

  start({ source, destination, visualConfig } = {}) {
    if (this.busy) fail('TRANSFER_EXPORT_BUSY', '已有个人 MOD 正在导出');
    this.#controller = new AbortController();
    this.#job = { id: crypto.randomUUID(), createdAt: new Date().toISOString(), state: 'preparing', busy: true,
      source: clone(source ?? {}), destination: destination ?? '', visualConfigOptions: clone(visualConfig ?? null), currentFile: null,
      filesDone: 0, totalFiles: 0, bytesDone: 0, totalBytes: 0, verifiedFiles: 0,
      message: '正在准备导出', warnings: [] };
    this.#run = new Promise(resolve => setImmediate(resolve)).then(() => this.#execute());
    return this.status();
  }

  cancel(id) {
    if (!id) return null;
    if (!this.#job || this.#job.id !== id) return this.status(id);
    if (this.busy && this.#job.state !== 'publishing') {
      this.#controller.abort();
      this.#job.message = '正在取消导出并清理暂存文件';
    }
    return this.status(id);
  }

  async wait(id) {
    if (!id) return null;
    if (!this.#job || this.#job.id !== id) return this.status(id);
    await this.#run;
    return this.status(id);
  }

  #checkCancelled() {
    if (this.#controller.signal.aborted) fail('TRANSFER_EXPORT_CANCELLED', '导出已取消');
  }

  async #phase(state, message) {
    this.#checkCancelled();
    this.#job.state = state;
    this.#job.message = message;
    await this.#hooks.onPhase?.(state, this.status());
    if (state !== 'publishing') this.#checkCancelled();
  }

  async #execute() {
    const job = this.#job, published = [];
    let staging, stagingIdentity, lock, lockIdentity, destinationIdentity, lockWritten = false;
    const stagingName = '.elderecho-export-' + job.id;
    const lockName = '.elderecho-export.lock';
    try {
      this.#checkCancelled();
      const captured = captureSource(job.source), config = captured.result.config;
      const preview = await previewExport({ source: config });
      const rules = await exportRules(config);
      const visual = await captureVisualExport(job.visualConfigOptions ?? {});
      captured.verify();
      job.source = clone(config);
      job.warnings = [...preview.warnings,
        ...preview.groups.flatMap(group => group.mods.flatMap(mod => mod.warnings.map(message => mod.name + '：' + message)))];
      if (visual) job.warnings.push(...visual.warnings);
      const destination = await canonicalDestination(job.destination);
      job.destination = destination;
      if ([config.modsDir, config.profileDir, ...(visual ? [visual.gameDir] : [])].some(source => overlaps(source, destination))) {
        fail('TRANSFER_DESTINATION_OVERLAP', '导出目录与来源 MOD 或当前 Profile 路径重叠');
      }
      await fs.mkdir(destination, { recursive: true });
      if (pathKey(await fs.realpath(destination)) !== pathKey(destination)) {
        fail('TRANSFER_DESTINATION_CHANGED', '导出目录实体在准备期间发生变化');
      }
      destinationIdentity = snapshot(await ordinary(destination, true));
      const lockPath = path.join(destination, lockName);
      try { lock = await fs.open(lockPath, 'wx'); }
      catch (error) {
        if (error.code === 'EEXIST') fail('TRANSFER_DESTINATION_BUSY', '该目录已有导出任务或未释放的导出锁，请等待任务结束，或选择新的导出目录', { path: lockPath });
        throw error;
      }
      lockIdentity = snapshot(await lock.stat());
      await lock.writeFile(job.id, 'utf8');
      lockWritten = true;
      await lock.sync();
      await requireUnused(destination, Boolean(visual), Boolean(rules));
      const stagingPath = path.join(destination, stagingName);
      await fs.mkdir(stagingPath);
      staging = stagingPath;
      stagingIdentity = snapshot(await ordinary(staging, true));
      const mods = preview.groups.flatMap(group => group.mods.map(mod => mod.name));
      const separators = [...new Set(preview.groups.map(group => group.sourceName).filter(Boolean))];
      const directories = [], files = [];
      const addTree = async (source, relative) => {
        this.#checkCancelled();
        const stat = await ordinary(source, true);
        const names = (await fs.readdir(source)).sort();
        directories.push({ source, relative, identity: snapshot(stat), names });
        for (const name of names) {
          const current = child(source, name), rel = path.join(relative, name);
          const currentStat = await fs.lstat(current);
          if (currentStat.isSymbolicLink()) fail('TRANSFER_CONTENT_UNSUPPORTED', '无法导出链接或目录联接：' + current, { path: current });
          if (currentStat.isDirectory()) await addTree(current, rel);
          else {
            await ordinary(current);
            files.push({ source: current, relative: rel, identity: snapshot(currentStat) });
          }
        }
      };
      for (const name of [...mods, ...separators]) await addTree(child(config.modsDir, name), path.join('mods', name));
      if (visual) {
        directories.push(...visual.directories.map(item => ({ ...item, visualRoot: visual.gameDir, relative: path.join('visual-config', item.path) })));
        files.push(...visual.files.map(item => ({ ...item, visualRoot: visual.gameDir, relative: path.join('visual-config', item.path) })));
      }
      if (rules) files.push({ source: rules.file, relative: 'AGENTS.md', identity: snapshot(rules.stat), projectRule: true });
      const profileFiles = [];
      for (const name of profileNames) {
        const bytes = captured.rawFiles[name], relative = path.join('profiles', config.profile, name);
        profileFiles.push({ name, present: bytes !== null, bytes: bytes?.length ?? 0 });
        if (bytes === null) { job.warnings.push('来源 Profile 缺少配置文件：' + name); continue; }
        const source = path.join(config.profileDir, name), stat = await ordinary(source);
        files.push({ source, relative, identity: snapshot(stat),
          expectedHash: crypto.createHash('sha256').update(bytes).digest('hex') });
      }
      job.totalFiles = files.length;
      job.totalBytes = files.reduce((sum, file) => sum + file.identity.size, 0);
      await fs.mkdir(path.join(staging, 'mods'));
      await fs.mkdir(path.join(staging, 'profiles', config.profile), { recursive: true });
      if (visual) await fs.mkdir(path.join(staging, 'visual-config'));
      for (const directory of directories) await fs.mkdir(path.join(staging, directory.relative), { recursive: true });
      await this.#phase('copying', '正在复制个人 MOD 和来源配置');
      for (const file of files) {
        this.#checkCancelled();
        job.currentFile = relativeName(file.relative);
        await this.#copyFile(file, staging);
        job.filesDone++;
        await this.#hooks.onCopiedFile?.(clone(file), this.status());
      }
      await this.#phase('verifying', '正在校验文件和来源状态');
      for (const file of files) {
        this.#checkCancelled();
        job.currentFile = relativeName(file.relative);
        await this.#verifyFile(file, staging);
        job.verifiedFiles++;
      }
      for (const directory of directories) {
        if (directory.visualRoot) await checkVisualSource(directory.visualRoot, directory.path);
        const stat = await ordinary(directory.source, true);
        if (!sameStat(directory.identity, snapshot(stat)) ||
            JSON.stringify((await fs.readdir(directory.source)).sort()) !== JSON.stringify(directory.names)) {
          fail('SOURCE_CHANGED', '导出期间来源目录发生变化', { path: directory.source });
        }
      }
      await this.#verifyStructure(staging, directories, files, config.profile, Boolean(visual));
      captured.verify();
      this.#checkCancelled();
      const manifest = { version: 1, id: job.id, createdAt: new Date().toISOString(), prefix: config.res,
        profile: config.profile, mods, separators, profileFiles,
        groups: preview.groups.map(group => ({ name: group.name, virtual: group.virtual,
          mods: group.mods.map(({ name, uuid, identity, enabled, listed }) => ({ name, uuid, identity, enabled, listed })) })),
        files: files.filter(file => !file.category && !file.projectRule).map(file => ({ path: relativeName(file.relative), bytes: file.identity.size, sha256: file.sha256 })) };
      if (rules) {
        const current = await exportRules(config), file = files.find(file => file.projectRule);
        if (current?.sourceId !== rules.sourceId) fail('SOURCE_CHANGED', '项目规则来源目录已变化');
        manifest.projectRules = { path: 'AGENTS.md', bytes: file.identity.size, sha256: file.sha256, sourceId: rules.sourceId };
      }
      if (visual) {
        manifest.visualConfig = { version: 1,
          files: files.filter(file => file.category).map(file => ({ path: file.path, category: file.category, bytes: file.identity.size, sha256: file.sha256 })),
          directories: visual.directories.map(({ path, category }) => ({ path, category })) };
        job.visualConfig = { state: 'completed', gameDir: visual.gameDir,
          files: manifest.visualConfig.files.map(item => ({ ...item, action: 'export', status: 'completed' })),
          directories: manifest.visualConfig.directories, warnings: visual.warnings, residualPaths: [],
          externalReferences: visual.externalReferences, missingReferences: visual.missingReferences };
      }
      const temporaryManifest = path.join(staging, 'export.json');
      const manifestHandle = await fs.open(temporaryManifest, 'wx');
      try { await manifestHandle.writeFile(JSON.stringify(manifest, null, 2) + '\n'); await manifestHandle.sync(); }
      finally { await manifestHandle.close(); }
      await this.#phase('publishing', '正在完成导出发布');
      for (const [name, kind] of [['mods', 'directory'], ['profiles', 'directory'],
        ...(visual ? [['visual-config', 'directory']] : []), ...(rules ? [['AGENTS.md', 'file']] : []), ['export.json', 'file']]) {
        await this.#hooks.beforePublish?.(name, this.status());
        const currentDestination = snapshot(await ordinary(destination, true));
        // Directory mtime/size change while staging and publishing are expected.
        if (['ino', 'birthtimeMs'].some(key => currentDestination[key] !== destinationIdentity[key]) ||
            pathKey(await fs.realpath(destination)) !== pathKey(destination)) {
          fail('TRANSFER_DESTINATION_CHANGED', '导出目录实体在发布期间发生变化');
        }
        await publish(path.join(staging, name), path.join(destination, name), kind);
        published.push(path.join(destination, name));
      }
      job.manifestPath = path.join(destination, 'export.json');
      job.state = 'completed';
      job.message = '个人 MOD 导出完成';
    } catch (error) {
      const cancelled = this.#controller.signal.aborted && job.state !== 'publishing';
      job.state = cancelled ? 'cancelled' : 'failed';
      job.message = cancelled ? '导出已取消' : error.message;
      if (job.visualConfig) {
        const visualPublished = published.includes(path.join(job.destination, 'visual-config'));
        job.visualConfig.state = visualPublished ? 'partial' : job.state;
        job.visualConfig.files = job.visualConfig.files.map(file => ({ ...file,
          status: visualPublished ? 'published' : job.state }));
        job.visualConfig.residualPaths = visualPublished ? [path.join(job.destination, 'visual-config')] : [];
      }
      if (!cancelled) job.error = { code: error.code || 'IO_ERROR', message: error.message, details: error.details };
      if (published.length) {
        job.residualPaths = [...published];
        job.message += '。已发布部分内容保留在目标目录，未生成完整导出清单';
      }
    } finally {
      if (staging) {
        try {
          // Only the unique, direct child created by this job can be removed.
          if (path.dirname(staging) !== job.destination || path.basename(staging) !== stagingName ||
              pathKey(await fs.realpath(staging)) !== pathKey(staging)) throw new Error('暂存目录路径校验失败');
          const current = await ordinary(staging, true);
          if (['ino', 'birthtimeMs'].some(key => current[key] !== stagingIdentity[key])) {
            throw new Error('暂存目录实体校验失败');
          }
          await fs.rm(staging, { recursive: true, force: true });
        } catch (error) {
          job.residualPaths = [...(job.residualPaths || []), staging];
          job.warnings.push('暂存目录清理失败：' + staging + '（' + error.message + '）');
        }
      }
      if (lock) {
        const lockPath = path.join(job.destination, lockName);
        try {
          const current = await fs.lstat(lockPath);
          const owned = !current.isSymbolicLink() && ['ino', 'birthtimeMs'].every(key => current[key] === lockIdentity[key]) &&
            (!lockWritten || await fs.readFile(lockPath, 'utf8') === job.id);
          await lock.close();
          lock = null;
          if (owned) await fs.unlink(lockPath);
          else job.warnings.push('导出锁已被外部修改，保留当前锁文件：' + lockPath);
        } catch (error) {
          job.warnings.push('导出锁释放失败：' + lockPath + '（' + error.message + '）');
        } finally { if (lock) await lock.close().catch(() => {}); }
      }
      job.currentFile = null;
      job.busy = false;
      job.updatedAt = new Date().toISOString();
      this.#finished.set(job.id, clone(job));
      if (this.#finished.size > 16) this.#finished.delete(this.#finished.keys().next().value);
    }
  }

  async #copyFile(file, staging) {
    if (file.visualRoot) await checkVisualSource(file.visualRoot, file.path);
    const input = await fs.open(file.source, 'r');
    try {
      const before = await ordinary(file.source);
      if (!sameStat(file.identity, snapshot(before)) || !sameStat(file.identity, snapshot(await input.stat()))) {
        fail('SOURCE_CHANGED', '复制前来源文件发生变化', { path: file.source });
      }
      const hash = crypto.createHash('sha256');
      const counter = new Transform({ transform: (chunk, encoding, callback) => {
        hash.update(chunk);
        this.#job.bytesDone += chunk.length;
        callback(null, chunk);
      } });
      const target = path.join(staging, file.relative);
      await pipeline(createReadStream(file.source, { fd: input.fd, autoClose: false }), counter,
        createWriteStream(target, { flags: 'wx', flush: true }), { signal: this.#controller.signal });
      file.sha256 = hash.digest('hex');
      if (!sameStat(file.identity, snapshot(await input.stat())) ||
          !sameStat(file.identity, snapshot(await ordinary(file.source))) ||
          (file.expectedHash && file.expectedHash !== file.sha256)) {
        fail('SOURCE_CHANGED', '复制期间来源文件发生变化', { path: file.source });
      }
      await fs.utimes(target, before.atimeMs / 1000, file.identity.mtimeMs / 1000);
    } finally { await input.close(); }
  }

  async #hashFile(file) {
    const hash = crypto.createHash('sha256');
    let bytes = 0;
    const counter = new Transform({ transform(chunk, encoding, callback) {
      hash.update(chunk); bytes += chunk.length; callback();
    } });
    await pipeline(createReadStream(file), counter, { signal: this.#controller.signal });
    return { bytes, sha256: hash.digest('hex') };
  }

  async #verifyFile(file, staging) {
    if (file.visualRoot) await checkVisualSource(file.visualRoot, file.path);
    if (!sameStat(file.identity, snapshot(await ordinary(file.source)))) fail('SOURCE_CHANGED', '校验期间来源文件发生变化', { path: file.source });
    const source = await this.#hashFile(file.source);
    if (!sameStat(file.identity, snapshot(await ordinary(file.source))) || source.sha256 !== file.sha256 || source.bytes !== file.identity.size) {
      fail('SOURCE_CHANGED', '校验期间来源文件发生变化', { path: file.source });
    }
    const targetPath = path.join(staging, file.relative);
    await ordinary(targetPath);
    const target = await this.#hashFile(targetPath);
    if (target.sha256 !== file.sha256 || target.bytes !== file.identity.size) {
      fail('TRANSFER_VERIFY_FAILED', '导出文件校验失败', { path: targetPath });
    }
  }

  async #verifyStructure(staging, directories, files, profile, visual) {
    const expected = new Set(['mods', 'profiles', path.join('profiles', profile),
      ...(visual ? ['visual-config'] : []),
      ...directories.map(directory => directory.relative), ...files.map(file => file.relative)]);
    const visit = async (directory, relative = '') => {
      this.#checkCancelled();
      for (const name of await fs.readdir(directory)) {
        const file = child(directory, name), current = path.join(relative, name);
        if (!expected.delete(current)) fail('TRANSFER_VERIFY_FAILED', '导出暂存区出现额外路径', { path: file });
        const stat = await fs.lstat(file);
        if (stat.isSymbolicLink()) fail('TRANSFER_VERIFY_FAILED', '导出暂存区出现链接', { path: file });
        if (stat.isDirectory()) await visit(file, current);
        else await ordinary(file);
      }
    };
    await visit(staging);
    if (expected.size) fail('TRANSFER_VERIFY_FAILED', '导出暂存区缺少文件或目录', { paths: [...expected] });
  }
}
