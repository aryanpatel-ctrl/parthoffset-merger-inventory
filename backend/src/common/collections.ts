/**
 * Adds one value to its key's list, in place. Spreading the list into a new one on every add
 * (`m.set(k, [...(m.get(k) ?? []), v])`) copies it each time: quadratic, seconds for a 60,000-row report
 */
export const pushTo = <K, V>(map: Map<K, V[]>, key: K, value: V): void => {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
};
