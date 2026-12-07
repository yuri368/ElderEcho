import fs from 'node:fs';
import path from 'node:path';
import { fail } from './errors.mjs';
import { child, readDirectoryIds } from './source.mjs';
import { hash, modRole, parseModlist } from './mo2.mjs';
import { textBytes, validUuid } from './text.mjs';
import { readMaybe, writeFlushed, renameReplacing } from './app-data.mjs';

const key = value => value.toLowerCase();
const equal = (left, right) => left === null ? right === null : right !== null && left.equals(right);
const decode = value => value === null ? null : Buffer.from(value, 'base64');
const encode = value => value === null ? null : value.toString('base64');
const digest = value => value === null ? null : hash(value);
const identity = dir => {
  const stat = fs.lstatSync(dir, { bigint: true });
  if (!stat.isDirectory() || stat.isSymbolicLink()) fail('SOURCE_CHANGED', '改名涉及的目录实体发生变化：' + dir);
  return { dev: String(stat.dev), ino: String(stat.ino), birth: String(stat.birthtimeNs) };
};
const sameEntity = (left, right) => ['dev', 'ino', 'birth'].every(field => left[field] === right[field]);
const profileEntries = config => fs.readdirSync(config.profilesDir, { withFileTypes: true }).map(entry =>
  [entry.name, entry.isSymbolicLink() ? 'link' : entry.isDirectory() ? 'directory' : 'other']).sort();

function validModName(name) {
  child('.', name);
  if (name.length > 255 || /[<>"|?*\x01-\x1f]/.test(name) || modRole(name) !== 'mod' ||
      /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name)) {
    fail('MOD_NAME_INVALID', '历史 MOD 名称不能用于 Windows 文件夹：' + name);
  }
}

export function planModNames(snapshot, layout, occupied) {
  const historical = new Map(snapshot.modConfig.mods.map(mod => [key(mod.uuid), mod.name]));
  const rows = [...layout.groups.flatMap(group => group.mods), ...layout.top.mods];
  const moves = rows.filter(row => historical.has(key(row.uuid)) && row.name !== historical.get(key(row.uuid)))
    .map(row => ({ uuid: row.uuid, from: row.name, to: historical.get(key(row.uuid)) }));
  const moving = new Set(moves.map(move => key(move.from)));
  const targets = new Set();
  for (const move of moves) {
    validModName(move.to);
    if (targets.has(key(move.to)) || occupied.some(([name]) => key(name) === key(move.to) && !moving.has(key(name))) ||
        layout.createDirectories.some(name => key(name) === key(move.to))) {
      fail('MOD_NAME_CONFLICT', '历史 MOD 名称已被其他对象占用：' + move.to, { name: move.to });
    }
    targets.add(key(move.to));
  }
  const names = new Map(moves.map(move => [key(move.uuid), move.to]));
  for (const row of rows) if (names.has(key(row.uuid))) row.name = names.get(key(row.uuid));
  return moves;
}

export function renameModReferences(bytes, moves) {
  if (bytes === null) return null;
  if (parseModlist(bytes).issues.length) fail('MOD_NAME_PROFILE_INVALID', '其他 Profile 的 modlist.txt 无法可靠解析');
  const format = textBytes(bytes), names = new Map(moves.map(move => [key(move.from), move.to]));
  const text = format.text.replace(/([^\r\n]+)(\r\n|\r|\n|$)/g, (original, line, eol) => {
    const name = line.slice(1);
    return /^[+-]/.test(line) && modRole(name) === 'mod' && names.has(key(name)) ? line[0] + names.get(key(name)) + eol : original;
  });
  const result = format.encode(text);
  if (parseModlist(result).issues.length) fail('MOD_NAME_PROFILE_INVALID', '改名会使其他 Profile 出现重复 MOD 名称，请先处理该配置');
  return result;
}

export function captureNameRestore(config, moves, id, directories, metadata) {
  if (!moves.length) return undefined;
  const manifest = profileEntries(config);
  if (manifest.some(([, type]) => type === 'link')) fail('MOD_NAME_PROFILE_INVALID', 'Profile 目录包含链接，无法完整同步名称引用');
  const profiles = [];
  for (const [name, type] of manifest) {
    if (type !== 'directory' || key(name) === key(config.profile)) continue;
    const dir = child(config.profilesDir, name), before = readMaybe(path.join(dir, 'modlist.txt'));
    const after = renameModReferences(before, moves);
    profiles.push({ name, identity: identity(dir), before: encode(before), after: encode(after),
      beforeHash: digest(before), afterHash: digest(after) });
  }
  if (profiles.length) readDirectoryIds(profiles.map(profile => child(config.profilesDir, profile.name)));
  const planned = moves.map((move, index) => {
    const temporary = `.elderecho-name-${id}-${index}`;
    if (fs.readdirSync(config.modsDir).some(name => key(name) === key(temporary))) fail('MOD_NAME_CONFLICT', '改名临时目录已被占用');
    return { ...move, temporary, identity: directories.find(dir => dir.name === move.from).identity,
      metaHash: metadata.find(meta => meta.name === move.from).digest };
  });
  return { moves: planned, manifest, profiles };
}

export function validateNameRestore(record) {
  const plan = record.nameRestore;
  if (!plan) return;
  if (!Array.isArray(plan.moves) || !Array.isArray(plan.profiles) || !Array.isArray(plan.manifest)) fail('RESTORE_RECOVERY_REQUIRED', '改名恢复记录不完整');
  const original = new Set(), destinations = new Set(), temporary = new Set();
  for (const [index, move] of plan.moves.entries()) {
    validModName(move.from); validModName(move.to); child(record.config.modsDir, move.temporary);
    if (!validUuid(move.uuid) || move.temporary !== `.elderecho-name-${record.id}-${index}` ||
        original.has(key(move.from)) || destinations.has(key(move.to)) || temporary.has(key(move.temporary)) ||
        !move.identity || !record.directories.some(dir => dir.name === move.from && sameEntity(dir.identity, move.identity))) {
      fail('RESTORE_RECOVERY_REQUIRED', '改名目录记录无效');
    }
    original.add(key(move.from)); destinations.add(key(move.to)); temporary.add(key(move.temporary));
  }
  for (const profile of plan.profiles) {
    child(record.config.profilesDir, profile.name);
    if (key(profile.name) === key(record.config.profile) || digest(decode(profile.before)) !== profile.beforeHash ||
        digest(decode(profile.after)) !== profile.afterHash || !profile.identity) fail('RESTORE_RECOVERY_REQUIRED', 'Profile 名称引用原文校验失败');
  }
}

export function nameLocations(record) {
  const plan = record.nameRestore, locations = new Map();
  if (!plan) return locations;
  const names = fs.readdirSync(record.config.modsDir);
  for (const move of plan.moves) {
    const candidates = new Set([move.from, move.temporary, move.to].map(key));
    const matches = names.filter(name => candidates.has(key(name)) && sameEntity(identity(child(record.config.modsDir, name)), move.identity));
    if (matches.length !== 1) fail('SOURCE_CHANGED', '无法确认改名 MOD 的目录实体：' + move.from);
    const name = matches[0], bytes = readMaybe(path.join(child(record.config.modsDir, name), 'meta.ini'));
    if (digest(bytes) !== move.metaHash) fail('SOURCE_CHANGED', '改名 MOD 的识别码记录已被外部修改：' + name);
    locations.set(move.from, name);
  }
  return locations;
}

export function verifyNameProfiles(record, mode = 'either') {
  const plan = record.nameRestore;
  if (!plan) return;
  if (JSON.stringify(profileEntries(record.config)) !== JSON.stringify(plan.manifest)) fail('SOURCE_CHANGED', 'Profile 目录清单发生变化，名称同步已暂停');
  for (const profile of plan.profiles) {
    const dir = child(record.config.profilesDir, profile.name);
    if (!sameEntity(identity(dir), profile.identity)) fail('SOURCE_CHANGED', 'Profile 目录已替换：' + profile.name);
    const bytes = readMaybe(path.join(dir, 'modlist.txt'));
    const valid = mode === 'either' ? equal(bytes, decode(profile.before)) || equal(bytes, decode(profile.after)) : equal(bytes, decode(profile[mode]));
    if (!valid) fail('SOURCE_CHANGED', 'Profile 的 MOD 列表出现外部修改：' + profile.name);
  }
}

export async function moveModNames(record, destination, verify, afterMove) {
  const moves = record.nameRestore?.moves || [];
  for (const phase of ['temporary', destination]) {
    for (const move of moves) {
      verify();
      const current = nameLocations(record).get(move.from), targetName = move[phase];
      if (current === move[destination] || current === targetName) continue;
      const target = child(record.config.modsDir, targetName);
      if (fs.existsSync(target)) fail('MOD_NAME_CONFLICT', '改名目标被占用：' + targetName);
      fs.renameSync(child(record.config.modsDir, current), target);
      await afterMove?.({ record, from: current, to: targetName, rollback: destination === 'from' });
    }
  }
}

export async function writeNameProfiles(record, destination, verify, afterWrite) {
  for (const profile of record.nameRestore?.profiles || []) {
    const bytes = decode(profile[destination]), other = decode(profile[destination === 'after' ? 'before' : 'after']);
    if (equal(bytes, other)) continue;
    const file = path.join(child(record.config.profilesDir, profile.name), 'modlist.txt');
    const temporary = path.join(path.dirname(file), `.elderecho-name-${record.id}.tmp`);
    verify();
    const existing = readMaybe(temporary);
    if (existing !== null && !equal(existing, bytes) && !equal(existing, other)) fail('RESTORE_RECOVERY_REQUIRED', 'Profile 改名临时文件内容未知');
    if (existing !== null) fs.unlinkSync(temporary);
    if (equal(readMaybe(file), bytes)) continue;
    writeFlushed(temporary, bytes);
    renameReplacing(temporary, file, () => {
      verify();
      if (!equal(readMaybe(temporary), bytes)) fail('RESTORE_RECOVERY_REQUIRED', 'Profile 改名临时文件已变化');
    });
    await afterWrite?.({ record, profile: profile.name, rollback: destination === 'before' });
  }
}
