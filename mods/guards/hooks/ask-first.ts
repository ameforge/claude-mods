// ask-first: a final reply that asks the user two or more questions gets one
// follow-up, so the agent settles what a lookup can before handing them over.
const CODE = /^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$|`[^`\n]*`/gm;
const QUESTION = /\?(?=[*_)"']*(?:\s|$))/g;

export const ASK_REASON =
  "Before the user answers, look up what you can: for each question you asked, check whether a read-only local action " +
  "settles it (docs, code, git history, config, a read-only MCP or DB query). Reading only: do not edit files, message " +
  "anyone or write to external systems. Keep as questions only what the user alone can settle: a preference, a decision, " +
  "a fact only they hold, or a go-ahead for an action. If a lookup settled a question, rewrite your previous answer in full " +
  "with those answers in place and only the remaining questions at the end. If none could be settled, say so in one line " +
  "and do not repeat the questions. No opener and no headings. " +
  "Reply in the language of the user's last message, not the language of this prompt.";

export const asksMany = (text: string) =>
  (text.replace(CODE, "").match(QUESTION)?.length ?? 0) >= 2;
