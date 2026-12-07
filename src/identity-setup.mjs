import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { hash } from './mo2.mjs';
import { fail } from './errors.mjs';
import { pathKey, readDirectoryIds } from './source.mjs';
import { readMaybe, writeFlushed, renameReplacing } from './app-data.mjs';

const binding = source => ({ instance: source.instance, mods: source.mods });
const setupKey = source => hash(Buffer.from(JSON.stringify(binding(source))));
const markerPath = config => path.join(config.instanceDir, 'ElderEcho', 'identity-initialization.json');

function checkedDirectory(config, create = false) {
  const directory = path.dirname(markerPath(config));
  for (const source of [config.modsDir, config.profilesDir, config.profileDir]) {
    if (pathKey(directory) === pathKey(source) || pathKey(directory).startsWith(pathKey(source) + path.sep)) {
      fail('IDENTITY_SETUP_UNAVAILABLE', '首次身份记录位置不能位于 MOD 或 Profile 目录内');
    }
  }
  if (create) {
    try { fs.mkdirSync(directory); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  try {
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || pathKey(fs.realpathSync.native(directory)) !== pathKey(directory)) {
      fail('IDENTITY_SETUP_UNAVAILABLE', '首次身份记录目录不能是链接或其他文件');
    }
  } catch (error) { if (!create && error.code === 'ENOENT') return false; throw error; }
  return true;
}

function readMarker(config) {
  if (!checkedDirectory(config)) return { version: 1, sources: {} };
  const bytes = readMaybe(markerPath(config));
  if (bytes === null) return { version: 1, sources: {} };
  let value;
  try { value = JSON.parse(bytes.toString('utf8')); } catch { return { version: 1, sources: {} }; }
  return value?.version === 1 && value.sources && typeof value.sources === 'object' && !Array.isArray(value.sources)
    ? value : { version: 1, sources: {} };
}

export function identitySetup(state) {
  const key = setupKey(state.source);
  let marker;
  try { marker = readMarker(state.config); } catch { marker = { sources: {} }; }
  const counts = { valid: 0, missing: 0, invalid: 0, duplicate: 0 };
  for (const mod of state.inventory) if (mod.role === 'mod' && Object.hasOwn(counts, mod.identity)) counts[mod.identity]++;
  return { completed: marker.sources[key]?.completed === true, key, ...counts };
}

export function completeIdentitySetup(state) {
  if (state.inventory.some(mod => mod.role === 'mod' && mod.identity === 'missing')) {
    fail('IDENTITY_VERIFY_FAILED', '仍有普通 MOD 缺失 UUID，首次身份初始化未完成');
  }
  const verify = () => {
    const [instance, mods] = readDirectoryIds([state.config.instanceDir, state.config.modsDir]);
    if (setupKey({ instance, mods }) !== setupKey(state.source)) fail('IDENTITY_STALE', '首次身份记录写入前来源目录实体已变化');
    checkedDirectory(state.config, true);
    readMaybe(markerPath(state.config));
  };
  verify();
  const value = readMarker(state.config), key = setupKey(state.source);
  value.sources[key] = { completed: true, completedAt: new Date().toISOString(), source: binding(state.source) };
  const file = markerPath(state.config), temporary = file + '.tmp-' + crypto.randomUUID();
  try {
    writeFlushed(temporary, Buffer.from(JSON.stringify(value, null, 2) + '\n'));
    renameReplacing(temporary, file, verify);
    const written = readMarker(state.config);
    if (written.sources[key]?.completed !== true) fail('IDENTITY_VERIFY_FAILED', '首次身份完成记录写后核验失败');
  } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
  const result = identitySetup(state);
  if (!result.completed) fail('IDENTITY_VERIFY_FAILED', '首次身份完成记录无法重新读取');
  return result;
}
