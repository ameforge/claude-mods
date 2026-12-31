// ask-first: a final reply that asks the user two or more questions gets one
// follow-up, so the agent settles what a lookup can before handing them over.
// It stays quiet when every question is a go-ahead, which no lookup can settle.
const CODE = /^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$|`[^`\n]*`/gm;
// A table row, or a bold question answered on its own line, asks the user nothing.
const ANSWERED = /^[ \t]*\|.*$|^[ \t]*\*\*[^*\n]*\?\*\*(?=[ \t]+\S)/gm;
const QUESTION = /[^\n?]*\?(?=[*_)"']*(?:\s|$))/g;
const GO_AHEAD =
  /(?:muốn|đồng ý|cho phép|duyệt)(?: để| cho)? (?:mình|tôi|em) [^.]*không\?$|(?<!\b(?:what|which|where|when|who|how)\b[^.]*)(?:(?:want|like) me to|\b(?:may|shall) i) [^.]*\?$/i;

export const ASK_REASON =
  "Before the user answers, look up what you can: for each question you asked, check whether a read-only local action " +
  "settles it (docs, code, git history, config, a read-only MCP or DB query). Reading only: do not edit files, message " +
  "anyone or write to external systems. Keep as questions only what the user alone can settle: a preference, a decision, " +
  "a fact only they hold, or a go-ahead for an action. If a lookup settled a question, rewrite your previous answer in full " +
  "with those answers in place and only the remaining questions at the end. If none could be settled, say so in one line " +
  "and do not repeat the questions. No opener and no headings. " +
  "Reply in the language of the user's last message, not the language of this prompt.";

// Its own text, since VERIFY_REASON and ASK_REASON joined disagree on repeating the open questions.
export const BOTH_REASON =
  "Before the user answers, settle what you can: check each unchecked item and each question you asked with a read-only " +
  "local action (read docs, code, git history or config, run existing tests or scripts, or a read-only MCP or DB query), " +
  "with any helper script in the scratchpad. Reading only: do not edit repo files, even temporarily, and do not message " +
  "anyone, other sessions and agents included, write to external systems or touch production. Keep as questions only what " +
  "the user alone can settle: a preference, a decision, a fact only they hold, or a go-ahead for an action not yet done " +
  "(assign, comment, commit, push).\n" +
  "If a check settled a question, showed an earlier claim was wrong, or found a fact that changes a conclusion or next " +
  "step, rewrite your previous answer in full as one answer: corrected claims and each result where it belongs, with how " +
  "you checked it, and at the end only what is still unchecked and the remaining questions. Otherwise write one line on " +
  "what you checked and how, or that nothing could be checked locally, and do not repeat the list or the questions. " +
  "No opener and no Checked or Remaining headings. " +
  "Reply in the language of the user's last message, not the language of this prompt.";

export const asksMany = (text: string) => {
  const asked =
    text.replace(CODE, "").replace(ANSWERED, "").match(QUESTION) ?? [];
  return asked.length >= 2 && !asked.every((q) => GO_AHEAD.test(q));
};
