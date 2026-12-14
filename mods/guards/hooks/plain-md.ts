// plain-md: markdown files carry no bold or italic. Only the text a Write or
// Edit adds is read, with code fences and inline code left as they are.
const MD_FILE = /\.md$/i;
const CODE = /^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$|`[^`\n]*`/gm;
const EMPHASIS = [
  /\*\*(?=\S)([^\n]*?\S)\*\*/g,
  /__(?=\S)([^\n]*?\S)__/g,
  /(?<![\w*\\])\*([^\s*](?:[^*\n]*[^\s*])?)\*(?![\w*])/g,
  /(?<![\w\\/])_([^\s_](?:[^_\n]*[^\s_])?)_(?![\w])/g,
];

const unwrap = (prose: string) =>
  EMPHASIS.reduce((text, re) => text.replace(re, "$1"), prose);

const toPlainMd = (text: string) => {
  let out = "";
  let at = 0;
  for (const code of text.matchAll(CODE)) {
    out += unwrap(text.slice(at, code.index)) + code[0];
    at = code.index + code[0].length;
  }
  return out + unwrap(text.slice(at));
};

export const plainMd = (path: string, text: string) => {
  if (!MD_FILE.test(path)) return undefined;
  const plain = toPlainMd(text);
  return plain === text ? undefined : plain;
};
