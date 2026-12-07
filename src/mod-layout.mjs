import { fail } from './errors.mjs';
import { validUuid } from './text.mjs';

const key = value => value.toLowerCase();
const uuidKey = value => validUuid(value) ? value.toLowerCase() : null;
const check = (condition, message, details) => {
  if (!condition) fail('MOD_LAYOUT_INVALID', message, details);
};
const separatorName = name => typeof name === 'string' && name.endsWith('_separator') &&
  !/[\\/\0\r\n]/.test(name);
const note = (code, message, details = {}) => ({ code, message, ...details });

// Edges describe file order, not MO2's reversed UI order. Every insertion checks
// reachability, so the stable topological walk never needs a random fallback.
function graph(nodes) {
  const edges = new Map(nodes.map(node => [node, new Set()]));
  const reaches = (from, to) => {
    const pending = [from], seen = new Set();
    while (pending.length) {
      const node = pending.pop();
      if (node === to) return true;
      if (seen.has(node)) continue;
      seen.add(node); pending.push(...edges.get(node));
    }
    return false;
  };
  return {
    add(before, after) {
      if (reaches(after, before)) return false;
      edges.get(before).add(after);
      return true;
    },
    ordered(preference) {
      const pending = new Set(nodes), result = [], incoming = new Map(nodes.map(node => [node, 0]));
      for (const successors of edges.values()) for (const next of successors) incoming.set(next, incoming.get(next) + 1);
      while (pending.size) {
        const ready = preference.find(node => pending.has(node) && incoming.get(node) === 0);
        check(ready !== undefined, '布局约束无法形成确定顺序');
        pending.delete(ready); result.push(ready);
        for (const next of edges.get(ready)) incoming.set(next, incoming.get(next) - 1);
      }
      return result;
    }
  };
}

function separatorOrder(historical, current, strategy, notes) {
  const added = current.filter(group => group.kind === 'new');
  // With no new separators the historical sequence is the entire graph.
  if (!added.length) return historical;
  if (strategy === 'B') return [...added, ...historical];
  const dag = graph([...historical, ...added]);
  historical.slice(1).forEach((group, index) => dag.add(historical[index], group));
  for (const group of added) {
    const index = current.indexOf(group);
    const before = current.slice(0, index).findLast(item => item.kind === 'historical');
    const after = current.slice(index + 1).find(item => item.kind === 'historical');
    // Rear anchor wins over front anchor when the restored history reverses them.
    for (const [left, right] of [[group, after], [before, group]]) {
      if (left && right && !dag.add(left, right)) notes.push(note('SEPARATOR_RELATION_DROPPED',
        `舍弃冲突的 MOD分隔符关系：${left.name} 在 ${right.name} 前`, { before: left.name, after: right.name }));
    }
  }
  added.slice(1).forEach((group, index) => {
    if (!dag.add(added[index], group)) notes.push(note('SEPARATOR_RELATION_DROPPED',
      `舍弃冲突的新增 MOD分隔符关系：${added[index].name} 在 ${group.name} 前`,
      { before: added[index].name, after: group.name }));
  });
  return dag.ordered([...added, ...historical]);
}

function aggressiveMods(base, additions, sourceRows, groupName, notes) {
  if (!additions.length) return base;
  const historic = new Map(base.map((mod, index) => [mod.uuid, index]));
  const fallback = [], positioned = [], anchors = new Map();
  for (const mod of additions) {
    const index = sourceRows.findIndex(row => row.uuid === mod.uuid);
    // A historical MOD returning to another group is not a useful anchor in this
    // group. Look past it for the nearest anchors that survive in this target.
    const before = sourceRows.slice(0, index).findLast(row => historic.has(row.uuid));
    const after = sourceRows.slice(index + 1).find(row => historic.has(row.uuid));
    const low = before ? historic.get(before.uuid) + 1 : 0;
    const high = after ? historic.get(after.uuid) : base.length;
    if ((!before && !after) || low > high) {
      fallback.push(mod);
      notes.push(note('NEW_MOD_POSITION_FALLBACK', `${mod.name} 回退到来源组内部最高优先级`,
        { uuid: mod.uuid, group: groupName, reason: low > high ? 'conflicting-anchors' : 'no-useful-anchors' }));
    } else { positioned.push(mod); anchors.set(mod, { before, after }); }
  }
  const dag = graph([...base, ...positioned]);
  base.slice(1).forEach((mod, index) => dag.add(base[index], mod));
  for (const mod of positioned) {
    const { before, after } = anchors.get(mod);
    if (before) dag.add(base[historic.get(before.uuid)], mod);
    if (after) dag.add(mod, base[historic.get(after.uuid)]);
  }
  positioned.slice(1).forEach((mod, index) => {
    if (!dag.add(positioned[index], mod)) notes.push(note('NEW_MOD_RELATION_DROPPED',
      `历史锚点优先，舍弃新增 MOD 关系：${positioned[index].name} 在 ${mod.name} 前`,
      { before: positioned[index].uuid, after: mod.uuid, group: groupName }));
  });
  return [...fallback, ...dag.ordered([...positioned, ...base])];
}

/**
 * Calculate file-order MOD layout without reading or writing any file.
 * snapshot is SnapshotStore.read(); current is captureSource(...).result.
 * The caller verifies source bindings and retains raw comments/special rows.
 */
export function computeModLayout(snapshot, current, options = {}) {
  const { separatorStrategy = 'A', modStrategy = 'conservative', newModState = 'preserve',
    associations = [], occupiedNames = [] } = options;
  check(['A', 'B'].includes(separatorStrategy) && ['conservative', 'aggressive'].includes(modStrategy) &&
    ['preserve', 'disable'].includes(newModState), '未知的全局恢复策略');
  check(Array.isArray(associations) && Array.isArray(occupiedNames) && occupiedNames.every(name => typeof name === 'string'),
    'MOD分隔符关联或名称占用数据无效');
  const history = snapshot?.modConfig;
  check(history && Array.isArray(history.groups) && Array.isArray(history.mods) &&
    Array.isArray(history.top?.uuids) && Array.isArray(current?.groups) && Array.isArray(current.mods) &&
    Array.isArray(current.inventory) && Array.isArray(current.top?.uuids), 'MOD 布局输入不完整');
  const blockingCodes = new Set(['UNKNOWN_MODLIST_LINE', 'DUPLICATE_MODLIST_ROW',
    'MOD_LINK_UNSUPPORTED', 'IDENTITY_READ_FAILED']);
  const sourceIssues = (current.issues || []).filter(item => blockingCodes.has(item.code));
  check(!sourceIssues.length, '当前配置或全实例身份无法可靠读取', sourceIssues);

  const notes = [], createDirectories = [], occupied = new Set(occupiedNames.map(key));
  const inventoryByName = new Map(), holders = new Map();
  for (const item of current.inventory) {
    check(typeof item.name === 'string' && !inventoryByName.has(key(item.name)), '库存对象名称重复或无效');
    inventoryByName.set(key(item.name), item); occupied.add(key(item.name));
    if (item.role === 'mod' && uuidKey(item.uuid)) {
      const id = uuidKey(item.uuid);
      if (!holders.has(id)) holders.set(id, []);
      holders.get(id).push(item);
    }
  }
  const historyById = new Map(), historicalByName = new Map();
  for (const mod of history.mods) {
    const id = uuidKey(mod.uuid);
    check(id && !historyById.has(id) && typeof mod.enabled === 'boolean', '历史 MOD 身份或启停无效');
    historyById.set(id, mod);
  }
  for (const group of history.groups) {
    check(separatorName(group.name) && !historicalByName.has(key(group.name)), '历史 MOD分隔符名称重复或无效');
    historicalByName.set(key(group.name), group);
  }
  const currentByName = new Map();
  for (const group of current.groups) {
    check(separatorName(group.name) && !currentByName.has(key(group.name)), '当前 MOD分隔符名称重复或无效');
    currentByName.set(key(group.name), group);
  }
  const participantById = new Map(), participantByName = new Map();
  for (const mod of current.mods) {
    check(typeof mod.name === 'string' && !participantByName.has(key(mod.name)), '当前普通 MOD 配置名称重复');
    const entity = inventoryByName.get(key(mod.name)), id = uuidKey(mod.uuid);
    if (!entity || entity.role !== 'mod' || entity.identity !== 'valid' || !id ||
        uuidKey(entity.uuid) !== id || holders.get(id)?.length !== 1 || participantById.has(id)) {
      fail('MOD_IDENTITY_BLOCKED', '参与恢复的普通 MOD 身份缺失、无效或不唯一',
        { name: mod.name, uuid: mod.uuid, holders: holders.get(id)?.map(item => item.name) || [] });
    }
    check(typeof mod.enabled === 'boolean', '当前 MOD 启停无效');
    const row = { uuid: id, name: entity.name, enabled: mod.enabled };
    participantById.set(id, row); participantByName.set(key(mod.name), row);
  }

  // Both inputs must describe each participating MOD exactly once. Ordering
  // comes from the group UUID arrays, not from inventory enumeration order.
  function readGroups(config, byId, historical) {
    const used = new Set();
    const read = (group, name) => {
      check(Array.isArray(group.uuids), '分组缺少 MOD 顺序');
      return group.uuids.map((uuid, index) => {
        const id = uuidKey(uuid), mod = byId.get(id);
        check(mod && !used.has(id), '分组中存在缺失、异常或重复 MOD 引用'); used.add(id);
        if (historical) check(mod.separator === name && mod.orderInGroup === index, '历史 MOD 归属与分组顺序矛盾');
        return mod;
      });
    };
    const groups = config.groups.map(group => ({ group, rows: read(group, group.name) }));
    const top = read(config.top, null);
    check(used.size === byId.size, '有普通 MOD 未出现在任何分组中');
    return { groups, top };
  }
  const historicRows = readGroups(history, historyById, true);
  const currentRows = readGroups(current, participantById, false);

  const mapping = new Map(), claimed = new Set();
  for (const association of associations) {
    const h = typeof association?.historical === 'string' && historicalByName.get(key(association.historical));
    const c = typeof association?.current === 'string' && currentByName.get(key(association.current));
    if (!h || !c || inventoryByName.get(key(c.name))?.role !== 'separator' ||
        mapping.has(h) || claimed.has(c)) {
      fail('SEPARATOR_ASSOCIATION_INVALID', 'MOD分隔符手动关联必须完整、存在且一对一', association);
    }
    mapping.set(h, c); claimed.add(c);
  }
  for (const h of history.groups) if (!mapping.has(h)) {
    const c = currentByName.get(key(h.name));
    if (c && !claimed.has(c) && inventoryByName.get(key(c.name))?.role === 'separator') {
      mapping.set(h, c); claimed.add(c);
    }
  }
  const historyTargets = new Map(), currentTargets = new Map();
  const historicalGroups = history.groups.map(h => {
    const c = mapping.get(h);
    const name = c ? inventoryByName.get(key(c.name)).name : h.name;
    if (!c) {
      if (occupied.has(key(name))) fail('SEPARATOR_NAME_CONFLICT', '缺失历史 MOD分隔符的重建名称已被占用', { historical: h.name, name });
      occupied.add(key(name)); createDirectories.push(name);
    }
    const output = { name, kind: 'historical', enabled: h.enabled ?? false, mods: [] };
    historyTargets.set(h, output);
    if (c) currentTargets.set(c, output);
    return output;
  });
  const currentSequence = currentRows.groups.map(({ group: c }) => {
    if (currentTargets.has(c)) return currentTargets.get(c);
    const entity = inventoryByName.get(key(c.name));
    if (entity?.role !== 'separator') {
      // A listed but absent historical group can be recreated, but its row is
      // not an existing anchor in the global separator ordering.
      const h = historicalByName.get(key(c.name));
      if (h && !mapping.has(h)) { currentTargets.set(c, historyTargets.get(h)); return null; }
      fail('MOD_LAYOUT_INVALID', '当前新增 MOD分隔符目录缺失，不能自动修复', { name: c.name });
    }
    const output = { name: entity.name, kind: 'new', enabled: c.enabled ?? false, mods: [] };
    currentTargets.set(c, output); return output;
  }).filter(Boolean);

  const missingMods = history.mods.filter(mod => !participantById.has(uuidKey(mod.uuid))).map(mod => ({ ...mod }));
  const restoreHistory = rows => rows.filter(mod => participantById.has(uuidKey(mod.uuid))).map(mod => ({
    ...participantById.get(uuidKey(mod.uuid)), enabled: mod.enabled
  }));
  historicRows.groups.forEach(({ group, rows }) => { historyTargets.get(group).mods = restoreHistory(rows); });
  const top = { kind: 'virtual-top', mods: restoreHistory(historicRows.top) };
  const temporary = [];
  function placeNew(target, rows, sourceName, isNewGroup = false) {
    const additions = rows.filter(mod => !historyById.has(mod.uuid)).map(mod => ({ ...mod,
      enabled: modStrategy === 'conservative' || newModState === 'disable' ? false : mod.enabled }));
    if (!additions.length) return;
    if (isNewGroup) { target.mods = additions; return; }
    if (modStrategy === 'aggressive') {
      target.mods = aggressiveMods(target.mods, additions, rows, target.name ?? 'Top', notes); return;
    }
    const stem = sourceName === null ? 'Top' : sourceName.slice(0, -'_separator'.length);
    let index = 0, name;
    do { name = `${stem}_临时分隔符${index || ''}_separator`; index++; } while (occupied.has(key(name)));
    occupied.add(key(name)); createDirectories.push(name);
    temporary.push({ name, kind: 'temporary', enabled: false, mods: additions });
    notes.push(note('TEMPORARY_SEPARATOR_CREATED', `计划创建临时 MOD分隔符：${name}`, { name, source: sourceName }));
  }
  // Source-current order is deliberate; historical snapshot order could differ.
  for (const { group, rows } of currentRows.groups) {
    const target = currentTargets.get(group);
    placeNew(target, rows, inventoryByName.get(key(group.name))?.name ?? group.name, target.kind === 'new');
  }
  placeNew(top, currentRows.top, null);
  const groups = [...temporary, ...separatorOrder(historicalGroups, currentSequence, separatorStrategy, notes)];
  const outputIds = [...groups.flatMap(group => group.mods), ...top.mods].map(mod => mod.uuid);
  check(outputIds.length === participantById.size && new Set(outputIds).size === participantById.size,
    '恢复布局未能使每个当前参与 MOD 恰好出现一次');
  return { groups, top, createDirectories, missingMods, notes };
}
