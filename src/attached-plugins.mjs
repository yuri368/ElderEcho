// Pure SSE star-format attached-plugin planning/rendering only (requirements §6.9–6.10).
// No filesystem access, availability scanning, game-rule inference, commit, backup,
// MOD writes, loadorder/lockedorder writes, timestamp changes or sorting tools.
// The caller supplies a fresh post-MOD capture and verified available/forced names,
// checks the target adapter/source binding, and owns baseline-safe disk publication.
import { fail } from './errors.mjs';
import { textBytes, validUuid } from './text.mjs';

const key = name => name.toLowerCase();
const uuidKey = value => validUuid(value) ? value.toLowerCase() : null;
const check = (condition, message, details) => {
  if (!condition) fail('ATTACHED_INPUT_INVALID', message, details);
};
const report = (code, name, message, details = {}) => ({ code, name, message, ...details });
const validName = name => typeof name === 'string' && name === name.trim() &&
  /\.(esp|esm|esl)$/i.test(name) && !/[\\/<>:"|?*\x00-\x1f]/.test(name) &&
  !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])\./i.test(name);

function names(values, label) {
  check(values && typeof values !== 'string' && typeof values[Symbol.iterator] === 'function', `${label}必须是名称集合`);
  const result = new Map();
  for (const name of values) {
    check(validName(name), `${label}包含非法插件名称`, { name });
    if (!result.has(key(name))) result.set(key(name), name);
  }
  return result;
}

/**
 * snapshot: SnapshotStore.read(); current: captureSource(...).result.
 * requireEnabled=false is for pre-MOD qualification; true enforces post-MOD state.
 * Only current.mods participants with a unique, valid whole-inventory UUID qualify.
 * SnapshotStore validates the complete snapshot; these local guards also reject
 * malformed plugin/identity inputs when the pure function is called independently.
 */
export function collectAttachedTargets(snapshot, current, { requireEnabled = true } = {}) {
  check(typeof requireEnabled === 'boolean' && Array.isArray(snapshot?.modConfig?.mods) &&
    Array.isArray(current?.mods) && Array.isArray(current.inventory), '附带插件输入不完整');
  const blockingCodes = new Set(['UNKNOWN_MODLIST_LINE', 'DUPLICATE_MODLIST_ROW',
    'MOD_LINK_UNSUPPORTED', 'IDENTITY_READ_FAILED', 'MOD_DIRECTORY_UNREADABLE']);
  const issues = (current.issues || []).filter(item => blockingCodes.has(item.code));
  check(!issues.length, '当前配置或身份无法可靠读取', issues);
  const inventory = new Map(), holders = new Map();
  for (const mod of current.inventory) {
    check(typeof mod?.name === 'string' && !inventory.has(key(mod.name)), '当前库存名称无效或重复');
    inventory.set(key(mod.name), mod);
    const id = uuidKey(mod.uuid);
    if (mod.role === 'mod' && id) {
      if (!holders.has(id)) holders.set(id, []);
      holders.get(id).push(mod);
    }
  }
  const participants = new Map(), participantNames = new Set();
  for (const mod of current.mods) {
    const id = uuidKey(mod?.uuid), entity = typeof mod?.name === 'string' && inventory.get(key(mod.name));
    if (!id || !entity || entity.role !== 'mod' || entity.identity !== 'valid' ||
        uuidKey(entity.uuid) !== id || holders.get(id)?.length !== 1 || participants.has(id) ||
        participantNames.has(key(mod.name)) || typeof mod.enabled !== 'boolean') {
      fail('ATTACHED_IDENTITY_BLOCKED', '参与恢复的 MOD 身份缺失、无效或不唯一', { name: mod?.name, uuid: mod?.uuid });
    }
    participants.set(id, mod); participantNames.add(key(mod.name));
  }
  const historical = new Map(), targets = new Map(), unknown = new Map(), notParticipating = [];
  for (const mod of snapshot.modConfig.mods) {
    const id = uuidKey(mod?.uuid);
    check(id && !historical.has(id) && typeof mod.name === 'string' &&
      typeof mod.enabled === 'boolean' && Array.isArray(mod.plugins), '历史 MOD 字段无效或 UUID 重复');
    historical.set(id, mod);
    const seen = new Set(), participant = participants.get(id);
    const reason = !participant ? 'HISTORICAL_MOD_MISSING' : !mod.enabled ? 'HISTORICAL_MOD_DISABLED' : null;
    for (const plugin of mod.plugins) {
      check(plugin && Object.keys(plugin).sort().join(',') === 'enabled,name' && validName(plugin.name) &&
        (typeof plugin.enabled === 'boolean' || plugin.enabled === null) && !seen.has(key(plugin.name)),
      '快照插件字段无效或同一 MOD 内名称重复', { uuid: id, plugin });
      const normalized = key(plugin.name), source = { uuid: id, modName: mod.name };
      seen.add(normalized);
      if (reason) {
        notParticipating.push(report(reason, plugin.name, reason === 'HISTORICAL_MOD_MISSING' ?
          '历史 MOD 当前未参与恢复，不提供插件授权' : '历史 MOD 在快照中禁用，不提供插件授权', source));
        continue;
      }
      if (requireEnabled && !participant.enabled) {
        fail('ATTACHED_MOD_NOT_ENABLED', '合格历史 MOD 尚未按计划启用，停止插件阶段', source);
      }
      if (plugin.enabled === null) {
        if (!unknown.has(normalized)) unknown.set(normalized, { name: plugin.name, sources: [] });
        unknown.get(normalized).sources.push(source);
        continue;
      }
      const target = targets.get(normalized);
      if (target && target.enabled !== plugin.enabled) {
        fail('ATTACHED_SNAPSHOT_CONFLICT', '合格快照记录对同名插件启停存在矛盾，停止插件阶段',
          { name: plugin.name, sources: [...target.sources, source] });
      }
      if (target) target.sources.push(source);
      else targets.set(normalized, { key: normalized, name: plugin.name, enabled: plugin.enabled, sources: [source] });
    }
  }
  // Report current-only records for visibility; they never create target authority.
  for (const [id, mod] of participants) {
    const previous = historical.get(id), recorded = new Set((previous?.plugins || []).map(item => key(item.name)));
    for (const plugin of mod.plugins || []) {
      check(validName(plugin.name), '当前插件名称无效', { name: plugin.name });
      if (!previous || !recorded.has(key(plugin.name))) notParticipating.push(report(
        previous ? 'PLUGIN_NOT_RECORDED' : 'NEW_MOD', plugin.name, '没有该 MOD 的历史插件记录授权', { uuid: id, modName: mod.name }));
    }
  }
  const unfinished = [...unknown].filter(([normalized]) => !targets.has(normalized)).map(([, item]) =>
    report('PLUGIN_STATE_UNKNOWN', item.name, '快照插件状态未知，不能生成启停指令', { sources: item.sources }));
  return { targets: [...targets.values()], unfinished, notParticipating };
}

function parse(bytes, file, star = true) {
  if (!Buffer.isBuffer(bytes)) fail('ATTACHED_FORMAT_UNSUPPORTED', `${file}不是可读取的字节数据`);
  let format;
  try { format = textBytes(bytes); }
  catch (error) { fail('ATTACHED_FORMAT_UNSUPPORTED', `${file}编码无法无损识别`, { reason: error.message }); }
  const lines = [...format.text.matchAll(/([^\r\n]*)(\r\n|\r|\n|$)/g)]
    .filter(match => match[0]).map(match => ({ raw: match[1], eol: match[2] }));
  const records = [], byName = new Map();
  for (const [index, line] of lines.entries()) {
    if (!line.raw.trim() || line.raw.trimStart().startsWith('#')) continue;
    const enabled = star && line.raw.startsWith('*'), name = enabled ? line.raw.slice(1) : line.raw;
    if (!validName(name)) fail('ATTACHED_FORMAT_UNSUPPORTED', `${file}含未知格式`, { line: index + 1 });
    const normalized = key(name);
    if (byName.has(normalized)) fail('ATTACHED_DUPLICATE_PLUGIN', `${file}含大小写等价的重复名称`, { name });
    const record = { key: normalized, name, enabled: Boolean(enabled), index };
    records.push(record); byName.set(normalized, record);
  }
  return { format, lines, records, byName };
}

/**
 * Checks the byte renderer's output independently: original physical lines,
 * spellings, EOLs and record order survive; only authorized stars and a sorted
 * terminal batch may change. Call with bytes actually read after publication.
 */
export function validateAttachedPlugins(beforeBytes, afterBytes, actions) {
  const before = parse(beforeBytes, 'plugins.txt'), after = parse(afterBytes, 'plugins.txt');
  check(Array.isArray(actions), '插件动作列表无效');
  const allowed = new Map(), appended = [];
  for (const action of actions) {
    check(['update', 'append', 'unchanged'].includes(action?.kind) && validName(action.name) &&
      typeof action.enabled === 'boolean' && !allowed.has(key(action.name)), '插件动作无效或重复');
    allowed.set(key(action.name), action);
    const original = before.byName.get(key(action.name));
    check(action.kind === 'append' ? !original : Boolean(original), '动作与当前插件存在性矛盾');
    if (action.kind === 'append') appended.push(action);
  }
  const reject = message => fail('ATTACHED_OUTPUT_MISMATCH', message);
  if (after.records.length !== before.records.length + appended.length) reject('插件输出记录数量不符');
  before.records.forEach((row, index) => {
    const actual = after.records[index], action = allowed.get(row.key);
    if (!actual || row.name !== actual.name || actual.enabled !== (action?.enabled ?? row.enabled)) {
      reject('已有插件名称、相对顺序、拼写或范围外启停改变');
    }
  });
  const sorted = [...appended].sort((a, b) => key(a.name) < key(b.name) ? -1 : key(a.name) > key(b.name) ? 1 : 0);
  appended.forEach((action, index) => {
    const row = after.records[before.records.length + index];
    if (action !== sorted[index] || !row || row.name !== action.name || row.enabled !== action.enabled) reject('追加批次或位置不符合授权');
  });
  const eol = before.lines.find(line => line.eol)?.eol || '\r\n';
  if (after.lines.length !== before.lines.length + appended.length) reject('插件物理行数量改变');
  const recordsByLine = new Map(before.records.map(row => [row.index, row]));
  before.lines.forEach((line, index) => {
    const actual = after.lines[index], record = recordsByLine.get(index);
    const action = record && allowed.get(record.key);
    const expected = action ? (action.enabled ? '*' : '') + record.name : line.raw;
    const boundary = appended.length && index === before.lines.length - 1 && !line.eol ? eol : line.eol;
    if (!actual || actual.raw !== expected || actual.eol !== boundary) reject('非目标原始行、注释或换行改变');
  });
  const ended = Boolean(before.lines.at(-1)?.eol);
  appended.forEach((action, index) => {
    const actual = after.lines[before.lines.length + index];
    if (actual.raw !== (action.enabled ? '*' : '') + action.name ||
        actual.eol !== (ended || index < appended.length - 1 ? eol : '')) reject('追加行或末行换行格式不符');
  });
  if (before.format.encoding !== after.format.encoding ||
      !before.format.encode(after.format.text).equals(afterBytes)) reject('插件编码或 BOM 改变');
  return true;
}

/** Returns bytes=null for a no-op; never writes the provided byte buffers. */
export function computeAttachedPlugins(snapshot, current, { pluginsBytes, loadorderBytes = null,
  availableNames, forcedEnabledNames = [], availabilityUnknown = false } = {}) {
  const collected = collectAttachedTargets(snapshot, current);
  check(typeof availabilityUnknown === 'boolean', '可用性未知标记无效');
  const available = names(availableNames, '可用插件'), forced = names(forcedEnabledNames, '强制启用插件');
  if (pluginsBytes === null) fail('ATTACHED_PLUGINS_MISSING', 'plugins.txt 缺失，不能推断为空列表');
  const input = parse(pluginsBytes, 'plugins.txt');
  const order = loadorderBytes === null ? null : parse(loadorderBytes, 'loadorder.txt', false);
  const actions = [], unfinished = [], managed = [], output = input.lines.map(line => ({ ...line }));
  const candidates = [
    ...collected.unfinished.map(item => ({ ...item, key: key(item.name), enabled: null })),
    ...collected.targets
  ];
  const additions = [];
  for (const target of candidates) {
    if (target.enabled === null && !forced.has(target.key)) {
      unfinished.push(report('PLUGIN_STATE_UNKNOWN', target.name,
        '快照插件状态未知，不能生成启停指令', { sources: target.sources }));
      continue;
    }
    const original = input.byName.get(target.key);
    if (availabilityUnknown) {
      unfinished.push(report('PLUGIN_AVAILABILITY_UNKNOWN', target.name, '无法确认恢复后插件文件是否可用')); continue;
    }
    if (!available.has(target.key)) {
      unfinished.push(report('PLUGIN_FILE_MISSING', target.name, '恢复后的有效环境没有可用同名插件文件')); continue;
    }
    if (forced.has(target.key)) {
      if (target.enabled === false) {
        unfinished.push(report('PLUGIN_FORCED_ENABLED', target.name, '已知强制启用规则不允许目标禁用状态'));
      } else {
        managed.push(report('PLUGIN_MANAGED_BY_MO2', target.name,
          target.enabled === null ? 'MO2 自动启用，备份中的开关为未知' : 'MO2 自动启用，备份记录为启用',
          { sources: target.sources, historicalEnabled: target.enabled }));
      }
      continue;
    }
    if (!original && order?.byName.has(target.key)) {
      unfinished.push(report('PLUGIN_ORDER_SOURCE_CONFLICT', target.name,
        '另一顺序来源已含该名称，不能保证追加后保护原位置')); continue;
    }
    if (original) {
      const kind = original.enabled === target.enabled ? 'unchanged' : 'update';
      actions.push({ kind, name: original.name, enabled: target.enabled, previousEnabled: original.enabled });
      output[original.index].raw = (target.enabled ? '*' : '') + original.name;
    } else additions.push({ kind: 'append', name: target.name, enabled: target.enabled });
  }
  additions.sort((a, b) => key(a.name) < key(b.name) ? -1 : key(a.name) > key(b.name) ? 1 : 0);
  const eol = input.lines.find(line => line.eol)?.eol || '\r\n';
  const ended = Boolean(input.lines.at(-1)?.eol);
  for (const [index, action] of additions.entries()) {
    if (output.length && !output.at(-1).eol) output.at(-1).eol = eol;
    output.push({ raw: (action.enabled ? '*' : '') + action.name, eol: ended || index < additions.length - 1 ? eol : '' });
  }
  actions.push(...additions);
  const rendered = input.format.encode(output.map(line => line.raw + line.eol).join(''));
  validateAttachedPlugins(pluginsBytes, rendered, actions);
  return { bytes: rendered.equals(pluginsBytes) ? null : rendered, actions, unfinished, managed,
    notParticipating: collected.notParticipating, targets: collected.targets };
}
