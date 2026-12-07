import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { captureSource, isPersonalModName, modRole, nameKey, parseModlist } from './mo2.mjs';
import { child, pathKey, validPersonalPrefix } from './source.mjs';
import { fail } from './errors.mjs';
import { textBytes, uuidMeta } from './text.mjs';
import { discoverVisualConfig, captureVisualExport, readVisualManifest, previewVisualImport } from './visual-config.mjs';

import { exportRules, validateRules, rulePlan, ruleBytes } from './project-rules.mjs';

const personalTransfer = (name, res) => name.toLowerCase() !== 'bs_output' && (isPersonalModName(name, res) ||
  (res === '368' && /^368[ _]BS_Output(?:$|[ ()［【（\[])/i.test(name)));

const profileNames = ['modlist.txt', 'plugins.txt', 'loadorder.txt', 'lockedorder.txt'];

function sourceInfo(config) {
  return { profile: config.profile, modsDir: config.modsDir, profileDir: config.profileDir, prefix: config.res };
}

// Counts are observed files only. complete=false keeps partial reads distinguishable.
async function directoryStats(directory) {
  const result = { files: 0, bytes: 0, complete: true, warnings: [] };
  const versions = [];
  async function visit(file, relative = '') {
    try {
      const stat = await fs.lstat(file);
      const type = stat.isSymbolicLink() ? 'link' : stat.isDirectory() ? 'directory' : stat.isFile() ? 'file' : 'other';
      versions.push([relative, type, stat.ino, stat.birthtimeMs, stat.size, stat.mtimeMs, stat.ctimeMs]);
      if (stat.isSymbolicLink()) {
        result.complete = false;
        result.warnings.push('已跳过链接或目录联接：' + file);
      } else if (stat.isDirectory()) {
        for (const name of (await fs.readdir(file)).sort()) {
          await visit(path.join(file, name), relative ? relative + '/' + name : name);
        }
      } else if (stat.isFile()) {
        result.files++;
        result.bytes += stat.size;
      } else {
        result.complete = false;
        result.warnings.push('已跳过特殊文件：' + file);
      }
    } catch (error) {
      versions.push([relative, 'unreadable', error.code || error.message]);
      result.complete = false;
      result.warnings.push('无法完整统计：' + file + '（' + error.message + '）');
    }
  }
  await visit(directory);
  return { ...result, signature: crypto.createHash('sha256').update(JSON.stringify(versions)).digest('hex') };
}

function selectedGroups(parsed, selected) {
  const remaining = new Map(selected.map(mod => [nameKey(mod.name), mod]));
  const take = rows => rows.flatMap(row => {
    const key = nameKey(row.name), mod = remaining.get(key);
    if (!mod) return [];
    remaining.delete(key);
    return [{ ...mod, enabled: row.enabled, listed: true }];
  });
  const groups = parsed.groups.map(group => ({
    name: group.name, importName: null, virtual: false, mods: take(group.mods)
  })).filter(group => group.mods.length);
  const top = [...take(parsed.tail), ...[...remaining.values()].map(mod => ({ ...mod, enabled: false, listed: false }))];
  if (top.length) groups.push({ name: 'Top', importName: null, virtual: true, mods: top });
  return groups;
}

function identityWarnings(mod) {
  const messages = { missing: '缺少 UUID', invalid: 'UUID 无效', duplicate: 'UUID 重复' };
  return messages[mod.identity] ? [messages[mod.identity] + (mod.reason ? '：' + mod.reason : '')] : [];
}

async function addStats(groups, modsDir) {
  const signatures = [];
  for (const group of groups) {
    for (const mod of group.mods) {
      const { signature, ...stats } = await directoryStats(child(modsDir, mod.name));
      signatures.push([mod.name, signature]);
      Object.assign(mod, { importName: null, ...stats,
        warnings: [...identityWarnings(mod), ...stats.warnings] });
      if (!mod.listed) mod.warnings.push('来源 Profile 未记录此目录，归入虚拟 Top');
    }
  }
  return signatures;
}

function totals(groups) {
  const mods = groups.flatMap(group => group.mods);
  return { mods: mods.length, groups: groups.length,
    files: mods.reduce((sum, mod) => sum + mod.files, 0),
    bytes: mods.reduce((sum, mod) => sum + mod.bytes, 0),
    identityIssues: mods.filter(mod => mod.identity !== 'valid').length,
    complete: mods.every(mod => mod.complete) };
}

function captureWarnings(captured) {
  return captured.result.issues.filter(item =>
    ['UNKNOWN_MODLIST_LINE', 'DUPLICATE_MODLIST_ROW', 'MOD_LINK_UNSUPPORTED',
      'MOD_DIRECTORY_UNREADABLE', 'IDENTITY_READ_FAILED'].includes(item.code)).map(item => item.message);
}

export async function previewExport({ source, visualConfig }) {
  const captured = captureSource(source), { config, inventory } = captured.result;
  const parsed = parseModlist(captured.rawFiles['modlist.txt']);
  const selected = inventory.filter(mod => ['mod', 'unavailable'].includes(mod.role) && personalTransfer(mod.name, config.res));
  const groups = selectedGroups(parsed, selected.map(mod => ({
    name: mod.name, uuid: mod.uuid, identity: mod.identity, reason: mod.reason
  })));
  await addStats(groups, config.modsDir);
  const warnings = captureWarnings(captured);
  const separators = new Map(inventory.filter(mod => mod.role === 'separator').map(mod => [nameKey(mod.name), mod.name]));
  for (const group of groups.filter(group => !group.virtual)) {
    group.sourceName = separators.get(nameKey(group.name)) ?? null;
    if (!group.sourceName) {
      warnings.push('来源分隔符实体目录缺失或不可用：' + group.name);
    }
  }
  captured.verify();
  const visual = visualConfig?.gameDir ? await discoverVisualConfig({ gameDir: visualConfig.gameDir }) : null;
  if (visual) {
    const selected = await captureVisualExport(visualConfig);
    visual.files = selected?.files.map(item => ({ path: item.path, category: item.category, bytes: item.identity.size, action: 'export' })) ?? [];
    visual.directories = selected?.directories.map(({ path, category }) => ({ path, category })) ?? [];
  }
  const rules = await exportRules(config);
  if (rules) warnings.push('随包导出项目规则：' + rules.file);
  return { projectRules: rules ? { path: 'AGENTS.md', source: rules.file } : null, mode: 'export', source: sourceInfo(config), prefix: config.res, groups,
    visualConfig: visual,
    profileFiles: profileNames.map(name => ({ name, present: captured.rawFiles[name] !== null,
      bytes: captured.rawFiles[name]?.length ?? 0 })), totals: totals(groups), warnings };
}

function packageName(name) {
  child('.', name);
  if (/[<>"|?*\p{Cc}]/u.test(name) || /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(name)) {
    fail('TRANSFER_MANIFEST_INVALID', '导出清单包含 Windows 无效名称：' + name);
  }
  return name;
}

// Every traversed package component is checked before reading its contents.
async function packageEntry(root, names, { optional = false, directory = false } = {}) {
  let file = root;
  for (let index = 0; index < names.length; index++) {
    file = child(file, names[index]);
    let stat;
    try { stat = await fs.lstat(file); }
    catch (error) {
      if (optional && error.code === 'ENOENT') return null;
      fail('TRANSFER_PACKAGE_INVALID', '导出包缺少或无法读取路径：' + file, error.message);
    }
    if (stat.isSymbolicLink()) fail('TRANSFER_PACKAGE_INVALID', '导出包路径含链接或目录联接：' + file);
    const needsDirectory = index < names.length - 1 || directory;
    if (needsDirectory ? !stat.isDirectory() : !stat.isFile()) {
      fail('TRANSFER_PACKAGE_INVALID', '导出包路径类型不正确：' + file);
    }
  }
  return file;
}

export async function readTransferPackage(packageDir) {
  if (typeof packageDir !== 'string' || !packageDir.trim()) fail('TRANSFER_PACKAGE_REQUIRED', '请选择导出包目录');
  const root = path.resolve(packageDir);
  let rootStat;
  try { rootStat = await fs.lstat(root); }
  catch { fail('TRANSFER_PACKAGE_INVALID', '导出目录不存在或无法访问，请重新选择'); }
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) fail('TRANSFER_PACKAGE_INVALID', '导出包必须为实体目录');
  const manifestPath = await packageEntry(root, ['export.json']);
  let manifest;
  const manifestBytes = await fs.readFile(manifestPath);
  try { manifest = JSON.parse(textBytes(manifestBytes).text); }
  catch (error) { fail('TRANSFER_MANIFEST_INVALID', '无法读取 export.json 清单', error.message); }
  if (!manifest || manifest.version !== 1 || !validPersonalPrefix(manifest.prefix) ||
      typeof manifest.profile !== 'string' || !Array.isArray(manifest.mods)) {
    fail('TRANSFER_MANIFEST_INVALID', 'export.json 需要 version=1、prefix、profile 和 mods 数组');
  }
  packageName(manifest.profile);
  const seen = new Set();
  for (const name of manifest.mods) {
    packageName(name);
    if (nameKey(name) === nameKey('BS_Output')) fail('TRANSFER_GENERIC_BS_OUTPUT', '该包包含通用 BS_Output；请用新版从来源重新导出。');
    if (modRole(name) !== 'mod' || seen.has(nameKey(name))) {
      fail('TRANSFER_MANIFEST_INVALID', '清单包含重复 MOD 名或非普通 MOD 目录：' + name);
    }
    seen.add(nameKey(name));
    await packageEntry(root, ['mods', name], { directory: true });
  }
  if (manifest.separators !== undefined) {
    if (!Array.isArray(manifest.separators)) fail('TRANSFER_MANIFEST_INVALID', 'separators 必须是数组');
    for (const name of manifest.separators) {
      packageName(name);
      if (modRole(name) !== 'separator' || seen.has(nameKey(name))) fail('TRANSFER_MANIFEST_INVALID', '分隔符名称无效或重复');
      seen.add(nameKey(name));
      await packageEntry(root, ['mods', name], { directory: true });
    }
  }
  if (manifest.files !== undefined) {
    if (!Array.isArray(manifest.files)) fail('TRANSFER_MANIFEST_INVALID', 'files 必须是数组');
    const paths = new Set();
    for (const file of manifest.files) {
      if (!file || typeof file.path !== 'string' || !Number.isSafeInteger(file.bytes) || file.bytes < 0 ||
          typeof file.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(file.sha256)) {
        fail('TRANSFER_MANIFEST_INVALID', 'files 项须包含有效 path、bytes 和 SHA-256');
      }
      const parts = file.path.split('/');
      parts.forEach(packageName);
      const modPath = parts.length >= 3 && parts[0] === 'mods' && seen.has(nameKey(parts[1]));
      const profilePath = parts.length === 3 && parts[0] === 'profiles' && parts[1] === manifest.profile && profileNames.includes(parts[2]);
      if ((!modPath && !profilePath) || paths.has(nameKey(file.path))) fail('TRANSFER_MANIFEST_INVALID', 'files 路径越界或重复：' + file.path);
      paths.add(nameKey(file.path));
    }
  }
  const profileFiles = [], rawFiles = {};
  for (const name of profileNames) {
    const file = await packageEntry(root, ['profiles', manifest.profile, name], { optional: name !== 'modlist.txt' });
    const bytes = file === null ? null : await fs.readFile(file);
    rawFiles[name] = bytes;
    profileFiles.push({ name, present: bytes !== null, bytes: bytes?.length ?? 0 });
  }
  const parsed = parseModlist(rawFiles['modlist.txt']);
  const selectedMods = new Set(manifest.mods.map(nameKey));
  for (const name of manifest.separators || []) {
    if (!parsed.groups.some(group => nameKey(group.name) === nameKey(name) && group.mods.some(mod => selectedMods.has(nameKey(mod.name))))) {
      fail('TRANSFER_MANIFEST_INVALID', '清单分隔符未对应所选 MOD 分组：' + name);
    }
  }
  if (manifest.profileFiles !== undefined && (!Array.isArray(manifest.profileFiles) ||
      manifest.profileFiles.length !== profileFiles.length || manifest.profileFiles.some((file, index) => !file ||
      file.name !== profileFiles[index].name || file.present !== profileFiles[index].present || file.bytes !== profileFiles[index].bytes))) {
    fail('TRANSFER_MANIFEST_INVALID', '清单 Profile 配置状态与实际文件不符');
  }
  const projectRules = validateRules(manifest.projectRules);
  if (projectRules) await ruleBytes(await packageEntry(root, ['AGENTS.md']), projectRules);
  const visualConfig = await readVisualManifest(root, manifest.visualConfig);
  return { root, manifest, manifestBytes, rawFiles, profileFiles, parsed, visualConfig, projectRules };
}

async function packageIdentity(directory) {
  try {
    const meta = await packageEntry(directory, ['meta.ini'], { optional: true });
    return uuidMeta(meta === null ? null : await fs.readFile(meta));
  } catch (error) {
    return { identity: 'invalid', uuid: null, reason: error.message };
  }
}

function availableName(original, occupied, separator = false) {
  const stem = separator ? original.replace(/_separator$/, '') : original;
  const suffix = separator ? '_separator' : '';
  let candidate = original;
  if (separator || occupied.has(nameKey(candidate))) {
    candidate = stem + '_导入' + suffix;
    let index = 1;
    while (occupied.has(nameKey(candidate))) candidate = stem + '_导入' + index++ + suffix;
  }
  occupied.add(nameKey(candidate));
  return candidate;
}

export async function previewImport({ source, packageDir, visualConfig }) {
  const pkg = await readTransferPackage(packageDir);
  const captured = captureSource(source), { config, inventory } = captured.result;
  const selected = [];
  for (const name of pkg.manifest.mods) {
    selected.push({ name, ...await packageIdentity(child(path.join(pkg.root, 'mods'), name)) });
  }
  const counts = new Map();
  for (const mod of [...selected, ...inventory]) if (mod.uuid) counts.set(mod.uuid, (counts.get(mod.uuid) || 0) + 1);
  for (const mod of selected) if (mod.uuid && counts.get(mod.uuid) > 1) mod.identity = 'duplicate';
  const groups = selectedGroups(pkg.parsed, selected);
  const contentVersions = await addStats(groups, path.join(pkg.root, 'mods'));
  const separators = new Map((pkg.manifest.separators || []).map(name => [nameKey(name), name]));
  for (const group of groups.filter(group => !group.virtual)) {
    group.sourceName = separators.get(nameKey(group.name)) ?? group.name;
    const { signature } = await directoryStats(child(path.join(pkg.root, 'mods'), group.sourceName));
    contentVersions.push([group.sourceName, signature]);
  }
  const occupied = new Set((await fs.readdir(config.modsDir)).filter(name => name !== '.elderecho-import.lock').map(nameKey));
  const targetParsed = parseModlist(captured.rawFiles['modlist.txt']);
  for (const group of targetParsed.groups) occupied.add(nameKey(group.name));
  for (const row of [...targetParsed.groups.flatMap(group => group.mods), ...targetParsed.tail]) occupied.add(nameKey(row.name));
  for (const row of targetParsed.special.filter(row => /^[+-]/.test(row.raw))) occupied.add(nameKey(row.raw.slice(1)));
  for (const group of groups) {
    group.importName = availableName(group.virtual ? 'Top_separator' : group.name, occupied, true);
    for (const mod of group.mods) {
      mod.importName = availableName(mod.name, occupied);
      mod.sourceEnabled = mod.enabled;
      mod.enabled = false;
    }
  }
  captured.verify();
  const digest = value => crypto.createHash('sha256').update(value).digest('hex');
  const packageMeta = [];
  for (const name of pkg.manifest.mods) {
    const meta = await packageEntry(pkg.root, ['mods', name, 'meta.ini'], { optional: true });
    packageMeta.push([name, meta === null ? null : digest(await fs.readFile(meta))]);
  }
  const targetMeta = [];
  for (const mod of inventory.filter(mod => mod.role === 'mod')) {
    try { targetMeta.push([mod.name, digest(await fs.readFile(child(child(config.modsDir, mod.name), 'meta.ini')))]); }
    catch (error) { if (error.code !== 'ENOENT') throw error; targetMeta.push([mod.name, null]); }
  }
  const targetEntries = [];
  for (const name of (await fs.readdir(config.modsDir)).filter(name => name !== '.elderecho-import.lock').sort()) {
    const stat = await fs.lstat(child(config.modsDir, name));
    targetEntries.push([name, stat.ino, stat.birthtimeMs, stat.isDirectory(), stat.isSymbolicLink()]);
  }
  const rootStat = await fs.lstat(pkg.root);
  const visual = await previewVisualImport({ packageDir: pkg.root, available: pkg.visualConfig, visualConfig });
  if (visual.gameDir) {
    const targets = [visual.gameDir, ...[...visual.files, ...visual.directories].map(item => path.join(visual.gameDir, item.path))];
    if (targets.some(target => [config.modsDir, config.profileDir].some(directory =>
      pathKey(target) === pathKey(directory) || pathKey(target).startsWith(pathKey(directory) + path.sep)))) {
      fail('VISUAL_PATH_UNSAFE', '画面配置的目标位于 MOD 或当前 Profile 目录内，请重新选择');
    }
  }
  const projectRules = await rulePlan(config, pkg.projectRules);
  const previewToken = digest(JSON.stringify({ source: captured.result.source,
    config, targetModlist: digest(captured.rawFiles['modlist.txt']), targetMeta, targetEntries,
    occupied: [...occupied].sort(), packageRoot: [pkg.root, rootStat.ino, rootStat.birthtimeMs],
    manifest: digest(pkg.manifestBytes), profiles: Object.entries(pkg.rawFiles).map(([name, bytes]) => [name, bytes === null ? null : digest(bytes)]),
    visualConfig: visual.token, projectRules,
    packageMeta, contentVersions, groups: groups.map(group => [group.name, group.importName, group.virtual,
      group.mods.map(mod => [mod.name, mod.importName, mod.uuid, mod.identity])]) }));
  captured.verify();
  return { mode: 'import', source: sourceInfo(config), packageDir: pkg.root,
    previewToken, visualConfig: visual, projectRules,
    prefix: pkg.manifest.prefix, groups, profileFiles: pkg.profileFiles, totals: totals(groups),
    warnings: [...(projectRules ? [projectRules.message] : []), ...pkg.parsed.issues.map(issue => issue.message), ...captureWarnings(captured)] };
}
