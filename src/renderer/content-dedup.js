/** Group verified SHA-256 results without modifying selection or queue entries. */
export function groupExactContent(items, hashes, isEligible = () => true) {
  const groups = new Map();
  const pending = [];
  const ordered = [...items].sort((a, b) => a.order - b.order);
  for (const item of ordered) {
    if (!isEligible(item)) continue;
    const record = hashes.get(item.id);
    // A hash is valid only for the currently selected URL and a completely
    // decoded image; stale probes and failed downloads remain unverified.
    if (!record || record.url !== item.url || record.valid !== true || !/^[a-f0-9]{64}$/i.test(record.sha256 || '')) {
      pending.push(item.id);
      continue;
    }
    const hash = record.sha256.toLowerCase();
    if (!groups.has(hash)) groups.set(hash, []);
    groups.get(hash).push(item.id);
  }
  const duplicates = [...groups.entries()].filter(([, ids]) => ids.length > 1)
    .map(([sha256, ids]) => ({ sha256, representative: ids[0], ids }));
  return { groups: duplicates, duplicateCount: duplicates.reduce((count, group) => count + group.ids.length - 1, 0), pending };
}

export function effectiveDeduplicatedIds(items, hashes, isEligible, keepAll = false) {
  const result = groupExactContent(items, hashes, isEligible);
  const excluded = new Set(keepAll ? [] : result.groups.flatMap(group => group.ids.slice(1)));
  return { ...result, excluded, ids: [...items].sort((a, b) => a.order - b.order)
    .filter(item => isEligible(item) && !excluded.has(item.id)).map(item => item.id) };
}
