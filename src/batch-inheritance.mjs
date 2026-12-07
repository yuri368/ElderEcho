import { fail } from './errors.mjs';
import { validUuid } from './text.mjs';

const key = name => name.toLowerCase();
const uuidKey = value => validUuid(value) ? value.toLowerCase() : null;
const check = (condition, message, details) => {
  if (!condition) fail('BATCH_INHERITANCE_INVALID', message, details);
};

// Pure proposal calculation, not a write API. The caller must bind the snapshot,
// verify source/metadata bytes, allocate fresh UUIDs and confirm the entire plan.
// Pair order comes from the two ordered UI selections, never names or UUID order.
export function computeBatchInheritance({ historicalMods, inventory, pairs, issues = [] }) {
  check(Array.isArray(historicalMods) && Array.isArray(inventory) && Array.isArray(pairs) && pairs.length > 0,
    'A nonempty batch and both MOD inventories are required');
  check(!issues.some(issue => ['MOD_LINK_UNSUPPORTED', 'IDENTITY_READ_FAILED', 'MOD_DIRECTORY_UNREADABLE'].includes(issue.code)),
    'Cannot determine UUID ownership while some MODs cannot be read');

  const current = inventory.filter(mod => mod.role === 'mod');
  const byName = new Map(), owners = new Map();
  for (const mod of current) {
    check(typeof mod.name === 'string' && mod.name.length > 0 && !byName.has(key(mod.name)),
      'Current MOD names must be unambiguous', { name: mod.name });
    byName.set(key(mod.name), mod);
    const uuid = uuidKey(mod.uuid);
    if (uuid) {
      if (!owners.has(uuid)) owners.set(uuid, []);
      owners.get(uuid).push(mod);
    }
  }

  const historyIndexes = new Set(), historicalUuids = new Set(), targets = new Set(), slots = new Set();
  const orderedPairs = pairs.map((pair, index) => {
    check(pair && Number.isInteger(pair.historyIndex) && pair.historyIndex >= 0 && pair.historyIndex < historicalMods.length,
      'Historical record index is missing or invalid', { pairIndex: index });
    check(typeof pair.targetName === 'string', 'Current target name is required', { pairIndex: index });
    const slotIndex = pair.slotIndex ?? index;
    check(Number.isSafeInteger(slotIndex) && slotIndex >= 0 && !slots.has(slotIndex),
      'Display slot must be a distinct nonnegative integer', { pairIndex: index });
    slots.add(slotIndex);
    const historical = historicalMods[pair.historyIndex], target = byName.get(key(pair.targetName));
    check(historical && validUuid(historical.uuid), 'Historical record has no valid UUID to inherit', { pairIndex: index, historyIndex: pair.historyIndex });
    check(target, 'Current target MOD was not found', { pairIndex: index, name: pair.targetName });
    check(!historyIndexes.has(pair.historyIndex), 'Historical record selected more than once', { pairIndex: index });
    check(!targets.has(key(target.name)), 'Current target selected more than once', { pairIndex: index, name: target.name });
    const uuid = uuidKey(historical.uuid);
    check(!historicalUuids.has(uuid), 'Different pairs cannot assign the same historical UUID', { pairIndex: index, uuid });
    historyIndexes.add(pair.historyIndex); historicalUuids.add(uuid); targets.add(key(target.name));
    return { historyIndex: pair.historyIndex, historical, target, uuid, slotIndex };
  });

  const changes = orderedPairs.map(({ target, uuid }) => ({
    name: target.name, oldUuid: uuidKey(target.uuid), uuid, fresh: false,
    unchanged: uuidKey(target.uuid) === uuid && ['valid', 'duplicate'].includes(target.identity)
  }));
  const displaced = new Map();
  for (const { uuid } of orderedPairs) {
    for (const owner of owners.get(uuid) || []) {
      // Selected owners receive their own paired UUID. Only external holders
      // need a new UUID; do not also reassign a target in a cross-pair cycle.
      if (!targets.has(key(owner.name)) && !displaced.has(key(owner.name))) {
        displaced.set(key(owner.name), { name: owner.name, oldUuid: uuid, uuid: null, fresh: true, unchanged: false });
      }
    }
  }
  changes.push(...displaced.values());

  const affected = new Set(changes.map(change => key(change.name)));
  const sequence = [];
  for (const change of changes) if (!change.unchanged && change.oldUuid) sequence.push({ name: change.name, clear: true });
  for (const change of changes) if (!change.unchanged) sequence.push({ name: change.name, clear: false });

  // The existing journal cannot restore an initially duplicated UUID safely
  // using its before-state uniqueness checks. Report the required direction;
  // integration must explicitly support and test it before enabling execution.
  const recoveryTarget = changes.some(change => change.oldUuid && (owners.get(change.oldUuid)?.length || 0) > 1) ? 'after' : 'before';
  return {
    pairs: orderedPairs.map(({ historyIndex, historical, target, uuid, slotIndex }, index) => {
      const holders = (owners.get(uuid) || []).filter(owner => key(owner.name) !== key(target.name));
      return { index, slotIndex, historyIndex, historyName: historical.name, targetName: target.name,
        oldUuid: uuidKey(target.uuid), newUuid: uuid,
        targetUnchanged: changes[index].unchanged,
        unchanged: changes[index].unchanged && holders.length === 0,
        holderNames: holders.map(owner => owner.name),
        displacedNames: holders.filter(owner => !targets.has(key(owner.name))).map(owner => owner.name) };
    }),
    changes, sequence, recoveryTarget, noop: sequence.length === 0,
    remainingDuplicates: [...owners].flatMap(([uuid, list]) => {
      const remaining = list.filter(mod => !affected.has(key(mod.name)));
      return remaining.length > 1 ? [{ uuid, names: remaining.map(mod => mod.name) }] : [];
    })
  };
}
