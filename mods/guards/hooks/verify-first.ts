// verify-first: a final reply that lists unchecked items gets one follow-up
// prompt, so the agent checks what it can before handing the list over.
// The phrase must label a list: within the first 40 chars of a line, ending in a colon,
// and not followed by "none" or "không có". A lone sentence such as "I didn't check X" does not fire.
const UNCHECKED =
  "(?:chưa (?:được )?(?:kiểm tra|đối chiếu|xác minh|check|test)|not (?:checked|done|verified|tested)" +
  "|(?:did not|didn't|have not|haven't) (?:check(?:ed)?|verif(?:y|ied)|test(?:ed)?))";
const NONE = String.raw`[ \t]*(?:\*\*|__)?[ \t]*(?:không có|none|nothing|n\/a)`;
const LABEL = new RegExp(
  String.raw`^.{0,40}?${UNCHECKED}[^:\n]{0,20}:(?!${NONE})`,
  "im",
);
export const VERIFY_REASON =
  "Verify each unchecked item now if a read-only local action can: read code, run existing tests or scripts, " +
  "or a read-only MCP or DB query, with any helper script in the scratchpad. Verifying means reading only: " +
  "do not edit repo files, even temporarily, and do not message other sessions or agents, write to external " +
  "systems or touch production. An action not yet done (assign, comment, commit, push) stays in the list as a question to the user.\n" +
  "Write it as the next part of your previous answer, with no opener and no Checked or Remaining headings: a " +
  "correction first if an earlier claim was wrong, each result as a plain fact with how you checked it, then what " +
  "remains as a question. If there is no list of unchecked items, say so in one line. " +
  "Reply in the language of the user's last message, not the language of this prompt.";

export const listsUnchecked = (text: string) => LABEL.test(text);
