/** US dollars with a fixed number of decimals. */
export const dollars = (value: number, decimals: number): string =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(value);

const rules = new Intl.PluralRules('en');
/** "1 message", "2 messages". */
export const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${rules.select(count) === 'one' ? one : many}`;

/** "item.create" as "Item: create". */
export const readable = (name: string): string => {
  const text = name.replaceAll('.', ': ').replaceAll('_', ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** The readable start of an error that carries raw validator JSON. `full` is set only when something was left out. */
export function shortError(text: string): { short: string; full?: string } {
  const at = text.search(/[[{]\s*["{[]/);
  if (at < 0 && text.length <= 200) return { short: text };
  let short = (at < 0 ? text : text.slice(0, at)).trim().replace(/[:\s]+$/, '');
  if (!short) {
    try {
      const issues = JSON.parse(text) as { path?: unknown[]; message?: string }[];
      short = issues.map((i) => [i.path?.join('.'), i.message].filter(Boolean).join(': ')).join('; ');
    } catch {
      // Not the validator's list: the full text stays under Details.
    }
  }
  short ||= 'Invalid data';
  return { short: short.length > 200 ? `${short.slice(0, 199)}…` : short, full: text };
}
