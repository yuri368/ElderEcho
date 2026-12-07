import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fail } from './errors.mjs';

const helper = fileURLToPath(new URL('./native/Read-DirectoryIdentity.ps1', import.meta.url));
export const pathKey = value => path.resolve(value).toLowerCase();

export const validPersonalPrefix = value => typeof value === 'string' &&
  value.trim().length > 0 && [...value].length <= 64 && !/\p{Cc}/u.test(value);

export function child(root, name) {
  if (typeof name !== 'string' || !name || name === '.' || name === '..' ||
      /[\\/\0:\r\n]/.test(name) || /[. ]$/.test(name)) fail('INVALID_NAME', '非法目录名称：' + name);
  return path.join(root, name);
}

export function directory(input) {
  if (typeof input !== 'string' || !input.trim()) fail('SOURCE_REQUIRED', '请选择来源目录');
  const actual = fs.realpathSync.native(path.resolve(input));
  if (!fs.statSync(actual).isDirectory()) fail('SOURCE_REQUIRED', '来源不是目录：' + input);
  return actual;
}

export function sourceConfig(input = {}) {
  const instanceDir = directory(input.instanceDir || (input.profilesDir && path.dirname(path.resolve(input.profilesDir))));
  const modsDir = directory(input.modsDir || path.join(instanceDir, 'mods'));
  const profilesDir = directory(input.profilesDir || path.join(instanceDir, 'profiles'));
  const profileDir = directory(child(profilesDir, input.profile));
  const res = input.res === undefined ? '368' : input.res;
  if (!validPersonalPrefix(res)) fail('INVALID_RES', '个人 MOD 名称前缀须为 1–64 个字符，不能全为空白或包含控制字符');
  return { instanceDir, modsDir, profilesDir, profileDir, profile: input.profile, res };
}

export function readDirectoryIds(paths) {
  if (process.platform !== 'win32') fail('SOURCE_ID_UNSUPPORTED', '当前目录标识适配器只支持 Windows 本地 NTFS');
  let output;
  try {
    output = execFileSync('pwsh.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', helper],
      { input: JSON.stringify({ paths }), encoding: 'utf8', windowsHide: true, timeout: 30000,
        maxBuffer: 16 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });
  } catch (error) {
    const detail = error.stdout?.toString().trim();
    fail('SOURCE_ID_UNAVAILABLE', '无法可靠读取来源目录实体标识', detail || error.message);
  }
  const result = JSON.parse(output.replace(/^\uFEFF/, ''));
  if (!result.ok || result.directories?.length !== paths.length) fail('SOURCE_ID_UNAVAILABLE', '目录实体标识结果不完整');
  return result.directories.map((entry, index) => {
    if (pathKey(entry.path) !== pathKey(paths[index]) || !/^[0-9a-f]{16}$/.test(entry.volumeSerial) ||
        !/^[0-9a-f]{32}$/.test(entry.fileId) || /^0+$/.test(entry.fileId) || !/^\d+$/.test(entry.creationTime)) {
      fail('SOURCE_ID_UNAVAILABLE', '来源在读取期间变化或标识无效');
    }
    return { path: pathKey(entry.path), volumeSerial: entry.volumeSerial, fileId: entry.fileId,
      creationTime: entry.creationTime, fileSystem: entry.fileSystem };
  });
}

export function bindSource(config) {
  const [instance, profile, mods, profiles] = readDirectoryIds(
    [config.instanceDir, config.profileDir, config.modsDir, config.profilesDir]);
  return { instance, profile, mods, profiles };
}

export function sameSource(saved, current) {
  return ['instance', 'profile', 'mods', 'profiles'].every(key =>
    saved?.[key] && current?.[key] && ['path', 'volumeSerial', 'fileId', 'creationTime', 'fileSystem']
      .every(field => saved[key][field] === current[key][field]));
}

export function listProfiles(input = {}) {
  const profilesDir = directory(input.profilesDir || path.join(directory(input.instanceDir), 'profiles'));
  return fs.readdirSync(profilesDir, { withFileTypes: true }).filter(entry => entry.isDirectory())
    .map(entry => entry.name).sort((a, b) => a.localeCompare(b, 'zh-CN'));
}
