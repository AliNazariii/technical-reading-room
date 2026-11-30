// Treat mixed technical labels and numeric ranges as left-to-right runs in Persian text.
const technical =
  /[a-z0-9]+(?:[./_:+#@-]+[a-z0-9]+)*(?:[ \u00a0]+[a-z0-9]+(?:[./_:+#@-]+[a-z0-9]+)*)*|[۰-۹٠-٩]+(?:[./:-][۰-۹٠-٩0-9]+)+/gi;

export function readingRuns(value: string): Array<{ text: string; ltr: boolean }> {
  const parts: Array<{ text: string; ltr: boolean }> = [];
  let next = 0;
  for (const match of value.matchAll(technical)) {
    const index = match.index;
    if (next < index) parts.push({ text: value.slice(next, index), ltr: false });
    parts.push({ text: match[0], ltr: true });
    next = index + match[0].length;
  }
  if (next < value.length) parts.push({ text: value.slice(next), ltr: false });
  return parts;
}
