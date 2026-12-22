// plain-md: markdown files carry no bold or italic. Only the text a Write or
// Edit adds is changed, with code fences and inline code left as they are. An
// Edit is read in place, as the fence or backtick around it is in the file.
const MD_FILE = /\.md$/i;
const CODE = /^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?^[ \t]*\1[^\n]*$|`[^`\n]*`/gm;
const EMPHASIS = [
  /\*\*(?=\S)([^\n]*?\S)\*\*/g,
  /__(?=\S)([^\n]*?\S)__/g,
  /(?<![\w*\\])\*([^\s*](?:[^*\n]*[^\s*])?)\*(?![\w*])/g,
  /(?<![\w\\/])_([^\s_](?:[^_\n]*[^\s_])?)_(?![\w])/g,
];

const unwrap = (prose: string) =>
  EMPHASIS.reduce((text, re) => text.replace(re, "$1"), prose);

// The part of a file from start to end, unwrapped outside the file's code.
const toPlainMd = (file: string, start: number, end: number) => {
  let out = "";
  let at = start;
  for (const code of file.matchAll(CODE)) {
    const from = Math.max(code.index, at);
    const to = Math.min(code.index + code[0].length, end);
    if (to <= from) continue;
    out += unwrap(file.slice(at, from)) + file.slice(from, to);
    at = to;
  }
  return out + unwrap(file.slice(at, end));
};

export const isMd = (path: string) => MD_FILE.test(path);

// shortcut: with replace_all only the first match is read in place; read each one if a file mixes code and prose matches.
export const plainMd = (path: string, text: string, file = "", old = "") => {
  if (!isMd(path)) return undefined;
  const lf = file.replace(/\r\n/g, "\n");
  const start = old ? lf.indexOf(old) : -1;
  const plain =
    start < 0
      ? toPlainMd(text, 0, text.length)
      : toPlainMd(
          lf.slice(0, start) + text + lf.slice(start + old.length),
          start,
          start + text.length,
        );
  return plain === text ? undefined : plain;
};
