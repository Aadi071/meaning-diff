const LONGEST = 60;

/** Characters that cannot be seen, or that look like a normal space. The normal space itself is fine inside quotes. */
const HIDDEN = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]|(?! )\p{Zs}/gu;
const SHORT: Record<string, string> = { "\n": "\\n", "\r": "\\r", "\t": "\\t" };

const escape = (char: string): string => SHORT[char] ?? `\\u{${char.codePointAt(0)!.toString(16)}}`;

/** Make hidden characters visible. */
export const visible = (text: string): string => text.replace(HIDDEN, escape);

/** An example for the report. A long one is shortened in the middle, with its length. */
export function example(text: string, quote: boolean): string {
  const characters = [...text];
  const long = characters.length > LONGEST;
  const part = long ? `${characters.slice(0, LONGEST / 2).join("")}…${characters.slice(-LONGEST / 4).join("")}` : text;
  // A quote or a backslash in the text must not look like the end of it, or like a hidden character.
  const shown = quote ? `"${visible(part.replace(/["\\]/g, "\\$&"))}"` : visible(part);
  return long ? `${shown} (${characters.length.toLocaleString("en-US")} characters)` : shown;
}
