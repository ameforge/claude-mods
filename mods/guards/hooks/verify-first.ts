// verify-first: a final reply that lists unchecked items is blocked once, so
// the agent checks what it can before handing the list over.
// START: the phrase opens a line or sentence (after an optional bullet, number, heading,
// bold marker, or a first-person subject such as "Mình vẫn" or "I").
// LABEL: the phrase sits in the first 40 chars of a line and ends in a colon.
// Neither fires when "none" or "không có" follows the colon, nor on a phrase quoted mid-sentence.
const UNCHECKED =
  "(?:chưa (?:được )?(?:kiểm tra|đối chiếu|xác minh|check|test)|not (?:checked|done|verified|tested)" +
  "|(?:did not|didn't|have not|haven't) (?:check(?:ed)?|verif(?:y|ied)|test(?:ed)?))";
const SUBJECT = String.raw`(?:(?:mình|tôi|em|i)[ \t]+(?:(?:vẫn|cũng|còn)[ \t]+)?)?`;
const NONE = String.raw`[ \t]*(?:\*\*|__)?[ \t]*(?:không có|none|nothing|n\/a)`;
const START = new RegExp(
  String.raw`(?:^|[.!?][ \t]+)[ \t]*(?:[-*+]|\d+[.)]|#+)?[ \t]*(?:\*\*|__)?[ \t]*${SUBJECT}${UNCHECKED}(?![^:\n]{0,20}:${NONE})`,
  "im",
);
const LABEL = new RegExp(
  String.raw`^.{0,40}?${UNCHECKED}[^:\n]{0,20}:(?!${NONE})`,
  "im",
);
export const VERIFY_REASON =
  "For each unchecked item:\n" +
  "- Verify it now if a read-only or local action in this session can: read code, run existing tests or " +
  "scripts locally, read-only MCP or DB query. Put any helper script in the scratchpad.\n" +
  "- Verifying means reading only: do not edit repo files, even temporarily, and do not message other " +
  "sessions or agents.\n" +
  "- An action not yet done (assign, comment, update a ticket, commit, push) stays in the list as a " +
  "question to the user.\n" +
  "- Never write to external systems, deploy, or access production to verify; for those, keep the item " +
  "and ask the user one question.\n" +
  "- If a check shows an earlier claim was wrong, open with the correction; if none was, say nothing about it.\n" +
  "- Write to the user as the next part of your previous answer: no opener about this prompt or the checks, " +
  "and no new Checked or Remaining headings. Give each verified result as a plain fact with how you checked " +
  "it, then what remains and why, as a question where the user must act. If there is no list of unchecked " +
  "items, say so in one line.\n" +
  "- Reply in the language of the user's last message, not the language of this prompt.";

export const listsUnchecked = (text: string) =>
  START.test(text) || LABEL.test(text);
