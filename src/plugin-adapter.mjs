import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fail } from './errors.mjs';
import { textBytes } from './text.mjs';
import { hash, pluginName } from './mo2.mjs';
import { readMaybe } from './app-data.mjs';

export const PLUGIN_FILES = ['plugins.txt', 'loadorder.txt', 'lockedorder.txt'];
export const PLUGIN_ADAPTER_IDS = ['mo2-2.4.4-sse-star', 'mo2-2.5.2-sse-star'];
const core = ['Skyrim.esm', 'Update.esm', 'Dawnguard.esm', 'HearthFires.esm', 'Dragonborn.esm'];
function iniValues(bytes) {
  const values = new Map(); let section = '';
  for (const line of textBytes(bytes).text.split(/\r\n|\r|\n/)) {
    const heading = line.match(/^\s*\[([^\]]+)\]\s*$/);
    if (heading) { section = heading[1]; continue; }
    const pair = line.match(/^\s*([^=;#]+?)\s*=\s*(.*?)\s*$/);
    if (pair) {
      const key = section + '/' + pair[1];
      if (values.has(key)) fail('PLUGIN_ADAPTER_UNSUPPORTED', '实例配置键重复：' + key);
      values.set(key, pair[2]);
    }
  }
  return values;
}
function iniPath(value) {
  if (!value) return null;
  if (value.startsWith('@ByteArray(') && value.endsWith(')')) value = value.slice(11, -1).replaceAll('\\\\', '\\');
  if (!path.isAbsolute(value) || /[\x00\r\n]/.test(value) || value.includes('%')) fail('PLUGIN_ADAPTER_UNSUPPORTED', '不能可靠解析实例 Data／overwrite 路径');
  return path.resolve(value);
}

// Each supported MO2 release uses its own SSE adapter identity.
export function resolvePluginAdapter(config) {
  const iniFile = path.join(config.instanceDir, 'ModOrganizer.ini'), bytes = readMaybe(iniFile);
  if (bytes === null) fail('PLUGIN_ADAPTER_UNSUPPORTED', '实例配置缺失');
  const values = iniValues(bytes);
  if (values.get('General/gameName') !== 'Skyrim Special Edition') fail('PLUGIN_ADAPTER_UNSUPPORTED', '插件适配仅支持 Skyrim Special Edition');
  const executable = path.join(config.instanceDir, 'ModOrganizer.exe');
  let version;
  try {
    version = execFileSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command',
      '$p = [Console]::In.ReadToEnd(); (Get-Item -LiteralPath $p).VersionInfo.FileVersion'],
    { input: executable, encoding: 'utf8', windowsHide: true, timeout: 10000, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  } catch { fail('PLUGIN_ADAPTER_UNSUPPORTED', '无法核对实例 MO2 版本；未按文件名推定兼容'); }
  const adapterId = `mo2-${version}-sse-star`;
  if (!PLUGIN_ADAPTER_IDS.includes(adapterId)) fail('PLUGIN_ADAPTER_UNSUPPORTED', '当前插件恢复仅适配 MO2 2.4.4 和 2.5.2', { version });
  const gamePath = iniPath(values.get('General/gamePath'));
  if (!gamePath) fail('PLUGIN_ADAPTER_UNSUPPORTED', '实例未提供可确认的游戏 Data 来源');
  const overwrite = iniPath(values.get('Settings/overwrite_directory')) || path.join(config.instanceDir, 'overwrite');
  const cccFile = path.join(gamePath, 'Skyrim.ccc'), ccc = readMaybe(cccFile);
  const cc = ccc === null ? [] : textBytes(ccc).text.split(/\r\n|\r|\n/).map(line => line.trim())
    .filter(line => line && !line.startsWith('#'));
  if (cc.some(name => !pluginName(name) || /[\\/:\0]/.test(name))) fail('PLUGIN_ADAPTER_UNSUPPORTED', 'Skyrim.ccc 记录无法可靠解析');
  return { id: adapterId, version, files: PLUGIN_FILES, missingBackup: 'reject-before-write',
    writeEncodings: ['utf8'],
    dataRoots: [path.join(gamePath, 'Data'), overwrite], forcedEnabledNames:
      values.get('Settings/force_enable_core_files') === 'false' ? [] : [...core, ...cc],
    dependencies: [{ file: iniFile, hash: hash(bytes) }, { file: executable, hash: hash(fs.readFileSync(executable)) },
      { file: cccFile, hash: ccc === null ? null : hash(ccc) }] };
}

export function captureAvailability(state, adapter) {
  const available = new Set(), checks = [], seen = new Set();
  const checkDirectory = dir => {
    if (seen.has(dir.toLowerCase())) return;
    seen.add(dir.toLowerCase());
    let st;
    try { st = fs.lstatSync(dir, { bigint: true }); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      checks.push(() => { if (fs.existsSync(dir)) fail('SOURCE_CHANGED', '有效 Data 目录已出现，须重读插件环境'); }); return;
    }
    if (!st.isDirectory() || st.isSymbolicLink()) fail('PLUGIN_AVAILABILITY_UNKNOWN', '有效 Data 目录不是可确认的普通目录：' + dir);
    const inspect = () => fs.readdirSync(dir, { withFileTypes: true }).filter(item => pluginName(item.name)).map(item => {
      if (!item.isFile() || item.isSymbolicLink()) fail('PLUGIN_AVAILABILITY_UNKNOWN', '插件文件类型无法确认：' + item.name);
      const file = path.join(dir, item.name), stat = fs.statSync(file, { bigint: true });
      return [item.name, String(stat.ino), String(stat.size), String(stat.mtimeNs)];
    }).sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
    const content = inspect(); content.forEach(item => available.add(item[0]));
    checks.push(() => {
      const now = fs.lstatSync(dir, { bigint: true });
      if (!now.isDirectory() || now.isSymbolicLink() || now.ino !== st.ino || now.birthtimeNs !== st.birthtimeNs ||
          JSON.stringify(inspect()) !== JSON.stringify(content)) fail('SOURCE_CHANGED', '插件可用性环境变化：' + dir);
    });
  };
  for (const mod of state.mods.filter(mod => mod.enabled)) checkDirectory(path.join(state.config.modsDir, mod.name));
  for (const dir of adapter.dataRoots || []) checkDirectory(dir);
  for (const dependency of adapter.dependencies || []) checks.push(() => {
    const bytes = readMaybe(dependency.file);
    if ((bytes === null ? null : hash(bytes)) !== dependency.hash) fail('SOURCE_CHANGED', '插件适配器依赖已变化');
  });
  return { availableNames: available, verify: () => checks.forEach(check => check()) };
}
