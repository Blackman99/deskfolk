/**
 * Fast, zero-allocation structural equality for JSON-shaped values (messages, turns, previews),
 * replacing `JSON.stringify(a) === JSON.stringify(b)` on hot paths in QuickJS.
 *
 * Matches JSON semantics for `undefined` object properties (a missing key equals a key whose value
 * is `undefined`), while short-circuiting immediately on reference equality or the first differing
 * field.
 */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  const aArr = Array.isArray(a);
  const bArr = Array.isArray(b);
  if (aArr !== bArr) return false;
  if (aArr) {
    const la = a as readonly unknown[];
    const lb = b as readonly unknown[];
    if (la.length !== lb.length) return false;
    for (let i = 0; i < la.length; i++) {
      if (!deepEqual(la[i], lb[i])) return false;
    }
    return true;
  }
  const oa = a as Record<string, unknown>;
  const ob = b as Record<string, unknown>;
  const keysA = Object.keys(oa);
  const keysB = Object.keys(ob);
  let definedA = 0;
  for (let i = 0; i < keysA.length; i++) {
    const k = keysA[i]!;
    const va = oa[k];
    if (va === undefined) continue;
    definedA += 1;
    if (!Object.prototype.hasOwnProperty.call(ob, k) || !deepEqual(va, ob[k])) return false;
  }
  let definedB = 0;
  for (let i = 0; i < keysB.length; i++) {
    if (ob[keysB[i]!] !== undefined) definedB += 1;
  }
  return definedA === definedB;
}
