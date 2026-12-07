import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fail } from './errors.mjs';
import { child, sourceConfig, bindSource, sameSource } from './source.mjs';
import { textBytes, uuidMeta } from './text.mjs';

export const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
export const nameKey = name => name.toLowerCase();
export const pluginName = name => /\.(esp|esm|esl)$/i.test(name);
// MO2 2.4.4 ModInfo::isBackupName/isSeparatorName; case-sensitive exact suffix rules.
export const modRole = name => /backup[0-9]*$/.test(name) ? 'backup' : name.endsWith('_separator') ? 'separator' : 'mod';
export const isPersonalModName = (name, res) => name.startsWith('(' + res) &&
  /^\([^)]*\)/.test(name) && (!/^\d+$/.test(res) || !/^\d/.test(name.slice(res.length + 1)));
const issue = (code, message, severity = 'error') => ({ code, message, severity });

class ReadSet {
  constructor() { this.reads = new Map(); }
  file(file) {
    let bytes;
    try { bytes = fs.readFileSync(file); }
    catch (error) { if (error.code !== 'ENOENT') throw error; bytes = null; }
    this.reads.set(file, { kind: 'file', fingerprint: bytes === null ? null : hash(bytes) });
    return bytes;
  }
  entries(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    const fingerprint = values => JSON.stringify(values.map(entry =>
      [entry.name, entry.isSymbolicLink() ? 'link' : entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : 'other']));
    this.reads.set(dir, { kind: 'directory', fingerprint: fingerprint(entries), calculate: fingerprint });
    return entries;
  }
  verify() {
    for (const [file, record] of this.reads) {
      let current;
      try {
        current = record.kind === 'directory' ? record.calculate(fs.readdirSync(file, { withFileTypes: true })
          .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) : hash(fs.readFileSync(file));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        current = null;
      }
      if (current !== record.fingerprint) fail('SOURCE_CHANGED', '采集期间来源发生变化，请刷新后重试', { path: file });
    }
  }
}

export function parseModlist(bytes) {
  const text = textBytes(bytes).text;
  const groups = [], special = [], issues = [], seen = new Set();
  let pending = [];
  text.split(/\r\n|\n|\r/).forEach((raw, index) => {
    if (!raw.trim() || raw.trimStart().startsWith('#')) return;
    if (raw.startsWith('*')) { special.push({ raw, index, kind: 'unmanaged' }); return; }
    if (!/^[+-]/.test(raw)) { issues.push(issue('UNKNOWN_MODLIST_LINE', `modlist.txt 第 ${index + 1} 行无法可靠解析`)); return; }
    const name = raw.slice(1);
    child('.', name);
    if (modRole(name) === 'backup') { special.push({ raw, index, kind: 'backup' }); return; }
    if (seen.has(nameKey(name))) issues.push(issue('DUPLICATE_MODLIST_ROW', '重复配置行：' + name));
    seen.add(nameKey(name));
    if (name.endsWith('_separator')) {
      groups.push({ name, order: groups.length, enabled: raw[0] === '+', mods: pending });
      pending = [];
    } else pending.push({ name, enabled: raw[0] === '+', index });
  });
  return { groups, tail: pending, special, issues };
}

export function pluginStates(bytes) {
  const states = new Map(), issues = [];
  if (bytes === null) return { states, issues: [issue('PLUGIN_STATES_UNKNOWN', 'plugins.txt 不存在，插件状态未知', 'warning')] };
  let text;
  try { text = textBytes(bytes).text; }
  catch (error) { return { states, issues: [issue('PLUGIN_STATES_UNKNOWN', error.message, 'warning')] }; }
  for (const raw of text.split(/\r\n|\n|\r/)) {
    if (!raw.trim() || raw.trimStart().startsWith('#')) continue;
    const enabled = raw[0] === '*', name = enabled ? raw.slice(1) : raw;
    if (!pluginName(name) || /[\\/\0]/.test(name)) {
      issues.push(issue('PLUGIN_STATES_UNKNOWN', '插件配置含无法识别的名称：' + raw, 'warning'));
      continue;
    }
    const key = nameKey(name);
    if (states.has(key)) {
      states.set(key, null);
      issues.push(issue('PLUGIN_STATES_UNKNOWN', '插件配置重复，状态未知：' + name, 'warning'));
    } else states.set(key, enabled);
  }
  return { states, issues };
}

function sourceGame(bytes) {
  if (bytes === null) return null;
  let section = '', values = [];
  for (const line of textBytes(bytes).text.split(/\r\n|\n|\r/)) {
    const heading = line.match(/^\s*\[([^\]]+)\]\s*$/);
    if (heading) { section = heading[1]; continue; }
    const match = section === 'General' && line.match(/^\s*gameName\s*=\s*(.*?)\s*$/);
    if (match) values.push(match[1]);
  }
  return values.length === 1 ? values[0] : null;
}

export function captureSource(input, { deferVerification = false } = {}) {
  const config = sourceConfig(input), reads = new ReadSet(), issues = [];
  const source = bindSource(config);
  const game = sourceGame(reads.file(path.join(config.instanceDir, 'ModOrganizer.ini')));
  const supported = game === 'Skyrim Special Edition';
  if (!supported) issues.push(issue('GAME_ADAPTER_UNSUPPORTED', '首版采集适配器仅支持明确识别的 Skyrim Special Edition 实例'));
  const rawFiles = {};
  for (const name of ['modlist.txt', 'plugins.txt', 'loadorder.txt', 'lockedorder.txt']) {
    rawFiles[name] = reads.file(path.join(config.profileDir, name));
  }
  if (rawFiles['modlist.txt'] === null) fail('MODLIST_MISSING', '所选 Profile 缺少 modlist.txt');
  const parsed = parseModlist(rawFiles['modlist.txt']);
  issues.push(...parsed.issues);
  const pluginState = pluginStates(supported ? rawFiles['plugins.txt'] : null);
  issues.push(...pluginState.issues);
  const inventory = [];
  for (const entry of reads.entries(config.modsDir)) {
    if (modRole(entry.name) === 'backup' && (entry.isDirectory() || entry.isSymbolicLink())) {
      inventory.push({ name: entry.name, role: 'backup', identity: 'excluded', uuid: null, plugins: [] });
      continue;
    }
    if (entry.isSymbolicLink()) {
      inventory.push({ name: entry.name, role: 'unavailable', identity: 'invalid', uuid: null, plugins: [], reason: '暂不支持 MOD 子目录链接' });
      issues.push(issue('MOD_LINK_UNSUPPORTED', entry.name + '：目录链接身份未验证，不能确认全实例 UUID 唯一性'));
      continue;
    }
    if (!entry.isDirectory()) continue;
    const dir = child(config.modsDir, entry.name);
    if (entry.name.endsWith('_separator')) {
      inventory.push({ name: entry.name, role: 'separator', identity: 'excluded', uuid: null, plugins: [] });
      continue;
    }
    let meta;
    try { meta = uuidMeta(reads.file(path.join(dir, 'meta.ini'))); }
    catch (error) {
      meta = { identity: 'invalid', uuid: null, reason: error.message };
      issues.push(issue('IDENTITY_READ_FAILED', entry.name + '：无法可靠读取身份，不能确认全实例唯一性'));
    }
    let plugins = [];
    try {
      plugins = reads.entries(dir).filter(file => file.isFile() && pluginName(file.name))
        .map(file => ({ name: file.name, enabled: pluginState.states.get(nameKey(file.name)) ?? null }));
    } catch (error) {
      issues.push(issue('MOD_DIRECTORY_UNREADABLE', entry.name + '：' + error.message));
    }
    inventory.push({ name: entry.name, role: 'mod', ...meta, plugins });
  }
  const holders = new Map();
  for (const mod of inventory.filter(mod => mod.uuid)) {
    if (!holders.has(mod.uuid)) holders.set(mod.uuid, []);
    holders.get(mod.uuid).push(mod);
  }
  for (const mods of holders.values()) if (mods.length > 1) for (const mod of mods) mod.identity = 'duplicate';
  const byName = new Map(inventory.map(mod => [nameKey(mod.name), mod]));
  const mods = [];
  const groups = parsed.groups.map(group => {
    if (byName.get(nameKey(group.name))?.role !== 'separator') {
      issues.push(issue('MISSING_SEPARATOR', '缺少实际 MOD分隔符目录：' + group.name));
    }
    return { kind: 'separator', name: group.name, order: group.order, enabled: group.enabled, uuids: [] };
  });
  const enrich = (row, separator, orderInGroup) => {
    const current = byName.get(nameKey(row.name));
    if (!current || current.role !== 'mod' || current.identity !== 'valid') {
      issues.push(issue('IDENTITY_UNRESOLVED', row.name + '：' +
        (current?.reason || current?.identity || '目录不存在'), 'error'));
    }
    const nameClass = isPersonalModName(row.name, config.res) ? 'RES' : 'NRES';
    const mod = { uuid: current?.uuid ?? null, name: row.name, relativePath: row.name, nameClass,
      separator, enabled: row.enabled, orderInGroup, plugins: current?.plugins || [] };
    mods.push(mod);
    for (const plugin of mod.plugins) if (plugin.enabled === null) {
      issues.push(issue('PLUGIN_STATE_UNKNOWN', row.name + ' / ' + plugin.name + '：状态未知', 'warning'));
    }
    return mod.uuid;
  };
  parsed.groups.forEach((group, index) => {
    groups[index].uuids = group.mods.map((row, order) => enrich(row, group.name, order));
  });
  const top = { kind: 'virtual-top', name: 'Top', uuids: parsed.tail.map((row, order) => enrich(row, null, order)) };
  const result = { config, source, game, inventory, groups, top, mods, special: parsed.special,
    issues, canBackup: !issues.some(item => item.severity === 'error') };
  function verify() {
    reads.verify();
    if (!sameSource(source, bindSource(config))) fail('SOURCE_CHANGED', '采集期间来源目录实体改变');
  }
  // Identity preparation extends the read set with its own target metadata and
  // verifies once at the end of describe(), instead of twice in the same read.
  if (!deferVerification) verify();
  return { result, rawFiles, verify };
}

export function scanSource(input) { return captureSource(input).result; }
