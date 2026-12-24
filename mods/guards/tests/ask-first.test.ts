import type {On} from "claude-code";
import {expect, test} from "claude-code/testing";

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

// 2026-12-10 to 12-20: the person asked five times why the agent asked what the docs answered.
test("ask-first follows up an answer that asks two or more questions", async ($, on) => {
  const prompts = engine(on);
  for (const text of [
    "Plan ready.\n\n1. Which branch?\n2. Should I keep the old flag?",
    "Bạn muốn deploy lên dev không? Hay **staging?**",
  ]) {
    await $.turn.complete({...answer, answer: text} as never);
    await $.turn.complete({...answer, answer: "Which one? And when?"} as never);
  }
  expect(prompts.length).toBe(2);
  expect(prompts[0]).toContain("look up what you can");
  expect(prompts[0]).toContain(
    "Keep as questions only what the user alone can settle",
  );
  expect(prompts[0]).toEndWith("not the language of this prompt.");
});

test("ask-first leaves one question, code and URLs alone", async ($, on) => {
  const prompts = engine(on);
  for (const text of [
    "Done. Should I push it?",
    "Run `a?` then:\n```\nx = y ? 1 : 2\nwhat? why?\n```",
    "See https://x.test/?a=1 and https://x.test/?b=2 for details.",
  ]) {
    await $.turn.complete({...answer, answer: text} as never);
  }
  expect(prompts).toEqual([]);
});

const both =
  "Done.\n\nNot checked:\n- the CI run\n\n1. Which branch?\n2. Keep the old flag?";

// Until 0.12.2 only verify-first's prompt went out, so nothing asked the agent to settle the questions.
test("an answer that meets verify-first and ask-first gets one follow-up for both", async ($, on) => {
  const prompts = engine(on);
  await $.turn.complete({...answer, answer: both} as never);
  // The follow-up's own answer meets both again and still ends the round.
  await $.turn.complete({...answer, answer: both} as never);
  expect(prompts.length).toBe(1);
  expect(prompts[0]).toContain(
    "each unchecked item and each question you asked",
  );
  expect(prompts[0]).toContain("do not edit repo files, even temporarily");
  expect(prompts[0]).toContain(
    "what is still unchecked and the remaining questions",
  );
  expect(prompts[0]).toEndWith("not the language of this prompt.");
});

for (const [off, sent, dropped] of [
  ["verify-first", "for each question you asked", "unchecked item"],
  ["ask-first", "Verify each unchecked item now", "each question you asked"],
] as const) {
  test(
    `with ${off} off, an answer that meets both gets the other guard's prompt`,
    {options: {off}},
    async ($, on) => {
      const prompts = engine(on);
      await $.turn.complete({...answer, answer: both} as never);
      expect(prompts.length).toBe(1);
      expect(prompts[0]).toContain(sent);
      expect(prompts[0]).not.toContain(dropped);
    },
  );
}
