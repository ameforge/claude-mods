// no-bullet: the Owner dislikes the bullet U+2022, so no text file people read
// gets one. In a markdown file a bullet that opens a line becomes "- "; any
// other is denied. A code file passes, as a regex may need the character.
const BULLET = "\u{2022}";
const LINE_BULLET = new RegExp(`^([ \\t]*)${BULLET}[ \\t]*`, "gm");
const MD_FILE = /\.md$/i;
const TEXT_FILE = /\.(?:mdx?|txt|html)$/i;

export const BULLET_REASON = `No ${BULLET} character here: use - for a list item, ✓ for a chosen option, or plain words.`;

export const hasBullet = (path: string, text: string) =>
  TEXT_FILE.test(path) && text.includes(BULLET);

export const unbullet = (path: string, text: string) =>
  MD_FILE.test(path) ? text.replace(LINE_BULLET, "$1- ") : text;
