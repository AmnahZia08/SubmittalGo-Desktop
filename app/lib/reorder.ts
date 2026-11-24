/**
 * Move one item to sit immediately after the drop target.
 * Returns a new array; no-ops return a shallow copy.
 */
export function moveItem<T>(items: readonly T[], fromIndex: number, afterIndex: number): T[] {
  if (
    fromIndex === afterIndex ||
    fromIndex === afterIndex + 1 ||
    fromIndex < 0 ||
    afterIndex < 0 ||
    fromIndex >= items.length ||
    afterIndex >= items.length
  ) {
    return items.slice();
  }
  const next = items.slice();
  const [removed] = next.splice(fromIndex, 1);
  if (removed === undefined) return items.slice();
  const insertAt = fromIndex < afterIndex ? afterIndex : afterIndex + 1;
  next.splice(insertAt, 0, removed);
  return next;
}
