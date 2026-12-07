import { validUuid } from './ui-model.mjs';

/**
 * Build stable, short display labels for UUIDs without changing their identity.
 * Invalid values are ignored. Labels are unique among distinct valid UUIDs.
 */
export function shortUuidLabels(values, minLength = 8) {
  const minimum = Number.isInteger(minLength) ? Math.min(32, Math.max(8, minLength)) : 8;
  const normalized = new Set();

  if (values == null || typeof values[Symbol.iterator] !== 'function') return new Map();

  for (const value of values) {
    if (typeof value !== 'string' || !validUuid(value)) continue;
    normalized.add(value.toLowerCase());
  }

  const compact = [...normalized].map(uuid => ({ uuid, hex: uuid.replaceAll('-', '') }));
  compact.sort((left, right) => left.hex < right.hex ? -1 : left.hex > right.hex ? 1 : 0);

  const labels = new Map();
  for (let index = 0; index < compact.length; index += 1) {
    const current = compact[index];
    const previous = compact[index - 1]?.hex;
    const next = compact[index + 1]?.hex;
    const needed = Math.max(minimum, commonPrefixLength(current.hex, previous) + 1, commonPrefixLength(current.hex, next) + 1);
    labels.set(current.uuid, current.hex.slice(0, Math.min(32, needed)));
  }

  return labels;
}

function commonPrefixLength(left, right = '') {
  let length = 0;
  while (length < left.length && length < right.length && left[length] === right[length]) length += 1;
  return length;
}
