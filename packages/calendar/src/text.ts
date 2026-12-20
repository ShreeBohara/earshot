// Small text helpers for calendar input, scanned with charCodeAt rather than regular expressions:
// ICS files and email addresses come from outside, and CodeQL's polynomial-ReDoS rule blocks
// merging a backtracking pattern over them.

/** `text` with ASCII letters in lower case and everything else as it is. */
export function lowerAscii(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    out += code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : text[i];
  }
  return out;
}

/** `text` with ASCII letters in upper case and everything else as it is. */
export function upperAscii(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    out += code >= 97 && code <= 122 ? String.fromCharCode(code - 32) : text[i];
  }
  return out;
}

/** Whether `text` starts with `prefix`, ignoring the case of ASCII letters. */
export function startsWithAscii(text: string, prefix: string, from = 0): boolean {
  if (text.length - from < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    let a = text.charCodeAt(from + i);
    let b = prefix.charCodeAt(i);
    if (a >= 65 && a <= 90) a += 32;
    if (b >= 65 && b <= 90) b += 32;
    if (a !== b) return false;
  }
  return true;
}

/** Whether a code unit is white space or a control character (C0, DEL, C1). */
function isSpaceOrControl(code: number): boolean {
  return code <= 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029;
}

/**
 * One line of plain text, as a title or a name is shown: control characters and line breaks as
 * spaces, runs of white space as one, trimmed, and at most `max` UTF-16 code units, never ending
 * in half a surrogate pair. Anything but a string reads as "".
 */
export function plainText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  let out = "";
  let space = false;
  for (let i = 0; i < value.length && out.length < max; i++) {
    const code = value.charCodeAt(i);
    if (isSpaceOrControl(code)) {
      space = out.length > 0;
      continue;
    }
    if (space) {
      if (out.length + 1 >= max) break;
      out += " ";
      space = false;
    }
    out += value[i];
  }
  const last = out.charCodeAt(out.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? out.slice(0, -1) : out;
}
