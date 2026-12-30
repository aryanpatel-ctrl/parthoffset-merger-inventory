/** Rows by a key, each group in the rows' own order (Map.groupBy, which Node 20 on the server does not have) */
export const groupBy = <T, K>(rows: readonly T[], keyOf: (row: T) => K): Map<K, T[]> => {
  const out = new Map<K, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const group = out.get(key);
    if (group) group.push(row); else out.set(key, [row]);
  }
  return out;
};
