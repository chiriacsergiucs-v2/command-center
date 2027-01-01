/** Says so when a picker holds only part of the list. */
export const cutNotice = (list: { items: unknown[]; total: number } | null | undefined): string =>
  list && list.total > list.items.length ? `The list is cut at ${list.items.length}: ${list.total - list.items.length} more items are not shown.` : '';

/**
 * The pipeline an editor shows. One that was just saved is taken from the save's answer until the reloaded list has it,
 * so the editor never jumps to the first pipeline in between.
 */
export function pickPipeline<T extends { id: string }>(list: T[], choice: string | null, saved: T | null): T | null {
  if (choice === 'new') return null;
  return list.find((p) => p.id === choice) ?? (saved && saved.id === choice ? saved : (list[0] ?? null));
}
