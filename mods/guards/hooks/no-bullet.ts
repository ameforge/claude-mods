// no-bullet: the Owner dislikes the bullet U+2022, so no file gets one. In a
// markdown file a bullet that opens a line becomes "- "; any other is denied.
// Written as an escape so this file itself passes the guard.
const BULLET = "\u{2022}";
const LINE_BULLET = new RegExp(`^([ \\t]*)${BULLET}[ \\t]*`, "gm");
const MD_FILE = /\.md$/i;

export const BULLET_REASON = `No ${BULLET} character here: use - for a list item, ✓ for a chosen option, or plain words.`;

export const hasBullet = (text: string) => text.includes(BULLET);

export const unbullet = (path: string, text: string) =>
  MD_FILE.test(path) ? text.replace(LINE_BULLET, "$1- ") : text;
