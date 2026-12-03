// Keep all fractional digits. Date.parse alone silently rounds evidence to milliseconds.
export function timelineInstant(value: string): string | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d+))?Z$/.exec(value);
  if (!match) return null;
  const seconds = match[1];
  const date = new Date(`${seconds}Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 19) !== seconds) return null;
  const digits = match[2] ?? "";
  let end = digits.length;
  while (end > 0 && digits[end - 1] === "0") end--;
  return seconds + digits.slice(0, end);
}

export function sameTimelineInstant(left: string, right: string): boolean {
  const a = timelineInstant(left);
  return a !== null && a === timelineInstant(right);
}
