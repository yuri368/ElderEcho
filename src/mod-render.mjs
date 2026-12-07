import { fail } from './errors.mjs';
import { modRole, nameKey, parseModlist } from './mo2.mjs';
import { child } from './source.mjs';
import { textBytes, validUuid } from './text.mjs';

const kinds = new Set(['historical', 'new', 'temporary']);
const reject = message => fail('MOD_LAYOUT_INVALID', message);

function validName(name) {
  child('.', name);
  if (/[<>"|?*\x01-\x1f]/.test(name) ||
      /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name)) {
    reject('布局包含非法 Windows 目录名称：' + name);
  }
}

function checkedLayout(layout) {
  if (!layout || !Array.isArray(layout.groups) || layout.top?.kind !== 'virtual-top' ||
      !Array.isArray(layout.top.mods)) reject('布局缺少真实分组或虚拟 Top');
  const names = new Set(), uuids = new Set();
  const addName = name => {
    validName(name);
    const key = nameKey(name);
    if (names.has(key)) reject('布局名称重复：' + name);
    names.add(key);
  };
  const mods = rows => {
    if (!Array.isArray(rows)) reject('分组 MOD 列表无效');
    return rows.map(row => {
      if (!row || typeof row.enabled !== 'boolean' || !validUuid(row.uuid)) reject('MOD 身份或启停无效');
      addName(row.name);
      if (modRole(row.name) !== 'mod') reject('普通 MOD 名称被识别为分隔符或原生备份：' + row.name);
      const uuid = row.uuid.toLowerCase();
      if (uuids.has(uuid)) reject('布局 UUID 重复：' + uuid);
      uuids.add(uuid);
      return { uuid, name: row.name, enabled: row.enabled };
    });
  };
  const groups = layout.groups.map(group => {
    if (!group || !kinds.has(group.kind) || typeof group.enabled !== 'boolean') reject('真实分组类型或启停无效');
    addName(group.name);
    if (modRole(group.name) !== 'separator') reject('真实分组必须使用 _separator 名称');
    return { name: group.name, kind: group.kind, enabled: group.enabled, mods: mods(group.mods) };
  });
  return { groups, top: { kind: 'virtual-top', mods: mods(layout.top.mods) } };
}

function parsed(bytes) {
  const value = parseModlist(bytes);
  if (value.issues.length) fail('MODLIST_INVALID', 'modlist.txt 包含未知或重复记录', value.issues);
  return value;
}

function sameRows(actual, expected) {
  return actual.length === expected.length && actual.every((row, index) =>
    nameKey(row.name) === nameKey(expected[index].name) && row.enabled === expected[index].enabled);
}

// UUID identity and directory availability are checked by the caller: modlist.txt contains neither.
export function validateRenderedLayout(bytes, layout) {
  const target = checkedLayout(layout), current = parsed(bytes);
  if (current.groups.length !== target.groups.length || current.groups.some((group, index) => {
    const expected = target.groups[index];
    return group.name !== expected.name || group.enabled !== expected.enabled || !sameRows(group.mods, expected.mods);
  }) || !sameRows(current.tail, target.top.mods)) {
    fail('MOD_LAYOUT_MISMATCH', '写入后 MOD 名单、启停、顺序或组尾归属不符合布局');
  }
  return true;
}

function lines(text) {
  return [...text.matchAll(/([^\r\n]*)(\r\n|\r|\n|$)/g)]
    .filter(match => match[0]).map(match => ({ raw: match[1], eol: match[2] }));
}

function managed(row) {
  return /^[+-]/.test(row.raw) && modRole(row.raw.slice(1)) !== 'backup';
}

// Pure byte renderer: no filesystem access, separator creation, backup or atomic commit.
export function renderModLayout(bytes, layout, { preserveCurrentNames = true } = {}) {
  const target = checkedLayout(layout), current = parsed(bytes), format = textBytes(bytes);
  const original = lines(format.text), output = [], ordinary = new Map();
  for (const row of [...current.groups.flatMap(group => group.mods), ...current.tail]) ordinary.set(nameKey(row.name), row.name);
  const normalize = row => ({ ...row, name: preserveCurrentNames ? ordinary.get(nameKey(row.name)) ?? row.name : row.name });
  for (const group of target.groups) group.mods = group.mods.map(normalize);
  target.top.mods = target.top.mods.map(normalize);
  const stream = target.groups.flatMap(group => [...group.mods, group]).concat(target.top.mods)
    .map(row => (row.enabled ? '+' : '-') + row.name);
  const fallbackEol = original.find(row => row.eol)?.eol || '\r\n';
  const ended = original.length > 0 && original.at(-1).eol !== '';
  let cursor = 0;
  for (const row of original) {
    if (!managed(row)) output.push({ ...row });
    else if (cursor < stream.length) output.push({ raw: stream[cursor++], eol: row.eol });
  }
  while (cursor < stream.length) {
    if (output.length && !output.at(-1).eol) output.at(-1).eol = fallbackEol;
    output.push({ raw: stream[cursor++], eol: cursor < stream.length || ended ? fallbackEol : '' });
  }
  const result = format.encode(output.map(row => row.raw + row.eol).join(''));
  validateRenderedLayout(result, target);
  // Compare untouched physical records, including comments, whitespace, unmanaged and backup rows.
  // Appending after a final unterminated record must add one boundary newline.
  const before = original.filter(row => !managed(row));
  const after = lines(textBytes(result).text).filter(row => !managed(row));
  if (before.length !== after.length || before.some((row, index) => {
    const actual = after[index];
    const boundaryAdded = row === original.at(-1) && !row.eol && actual.eol === fallbackEol &&
      output.some(entry => managed(entry));
    return row.raw !== actual.raw || (row.eol !== actual.eol && !boundaryAdded);
  })) fail('MOD_LAYOUT_PRESERVATION', '无法无损保留未参与的 modlist.txt 行');
  return result;
}
