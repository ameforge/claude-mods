import type {On} from "claude-code";
import {expect, test} from "claude-code/testing";

// The engine beneath the mod ends each turn and records the prompts it is handed.
const engine = (on: On) => {
  const prompts: string[] = [];
  on("turn.complete", () => ({text: ""}));
  on("prompt.submit", (_$, e) => {
    prompts.push(e.text);
    return {text: e.text};
  });
  return prompts;
};

const answer = {durationMs: 1000, isAborted: false, reason: "answer"};

test("verify-first follows up an answer that lists unchecked items", async ($, on) => {
  const prompts = engine(on);
  for (const text of [
    "Done.\n\nNot checked:\n- the Windows path",
    "- **Not verified**: the CI run",
    "Những gì chưa kiểm tra: build trên CI",
    "Còn lại mình chưa kiểm tra:\n- `computeFinancialModel` có dữ liệu category",
  ]) {
    await $.turn.complete({...answer, answer: text} as never);
    // The follow-up's own answer ends the round.
    await $.turn.complete({...answer, answer: "Not checked: x"} as never);
  }
  expect(prompts.length).toBe(4);
  expect(prompts[0]).toContain("Verify each unchecked item now");
  // A 2026-11-13 follow-up assigned four Jira tickets nobody asked for.
  expect(prompts[0]).toContain("stays in the list as a question");
  // Week to 2026-11-30: follow-ups edited a Jira comment, messaged an agent and patched repo files to "verify".
  expect(prompts[0]).toContain(
    "do not edit repo files, even temporarily, and do not message other sessions",
  );
  expect(prompts[0]).toContain("If there is no list of unchecked items");
  // 2026-12-03: follow-ups opened with a re-check report and Checked/Remaining headings instead of continuing the answer.
  expect(prompts[0]).toContain("no Checked or");
  // 2026-12-14: 69 follow-ups in 7.5 days read as a fragmented second answer; rewrite only when a claim changed.
  expect(prompts[0]).toContain("rewrite your previous answer in full");
  expect(prompts[0]).toContain("Otherwise write one line");
  expect(prompts[0]).toContain("do not repeat questions already asked");
  // 20 of 76 follow-ups to a Vietnamese conversation were answered in English.
  expect(prompts[0]).toEndWith("not the language of this prompt.");
});

test("verify-first leaves clean answers, lone sentences, subagents and interrupts alone", async ($, on) => {
  const prompts = engine(on);
  for (const text of [
    "Done.\n\nNot checked: none",
    "The old hook printed not checked items too.",
    "Bạn hỏi mình chưa kiểm tra gì thì xem log.",
    "All green.",
    // 2026-12-07: a follow-up after every passing "I didn't check X" felt like noise; only a labelled list fires now.
    "I didn't verify the Windows path.",
    "- Script có thể bỏ sót. Tôi chưa kiểm tra trường hợp này.",
    "Mình vẫn chưa kiểm tra `computeFinancialModel` có dữ liệu category.",
  ]) {
    await $.turn.complete({...answer, answer: text} as never);
  }
  const unchecked = "Not checked:\n- the Windows path";
  await $.turn.complete({...answer, agentId: "a1", answer: unchecked} as never);
  await $.turn.complete({
    ...answer,
    answer: unchecked,
    isAborted: true,
    reason: "aborted",
  } as never);
  expect(prompts).toEqual([]);
});
