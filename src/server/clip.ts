/** Cuts the middle out of text over `max` characters and says how much: the start and the latest part stay. */
export function clipMiddle(text: string, max: number): { text: string; omitted: number } {
  if (text.length <= max) return { text, omitted: 0 };
  // Room for the marker, whose number is never longer than that of the whole text.
  const keep = max - `\n[truncated ${text.length} characters]\n`.length;
  const head = Math.ceil(keep / 2);
  const omitted = text.length - keep;
  return { text: `${text.slice(0, head)}\n[truncated ${omitted} characters]\n${text.slice(text.length - (keep - head))}`, omitted };
}
