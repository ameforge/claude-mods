import type {On} from "claude-code";
import {expect, test} from "claude-code/testing";

const TOOL = "mcp__lab__fetch";

// The engine beneath the mod answers the lab tool with the next queued result.
const engine = (on: On, answers: object[]) => {
  on("tool.call", {tool: TOOL as never}, () => answers.shift() as never);
  on("tool.call", {tool: "Bash"}, () => ({result: "ok"}) as never);
  on("session.cwd", () => ({value: "D:/ws/app"}) as never);
};

// 2026-12-10 to 12-20: 118 Poll results over 25,000 characters and 126 compactions.
test("big-output adds a note to a result over 20,000 characters", async ($, on) => {
  engine(on, [
    {result: "x", text: "x".repeat(20_001)},
    {result: "x", text: "x".repeat(20_000)},
  ]);
  const big = await $.tool.call({tool: TOOL} as never);
  expect(big.context?.join("\n")).toContain(
    "That tool result was 20001 characters",
  );
  const fine = await $.tool.call({tool: TOOL} as never);
  expect(fine.context).toBeUndefined();
});

// 2026-12-10 to 12-20: 37 sessions hit one error three or more times, one of them 60 times.
test("repeat-error adds a note from the second identical error on", async ($, on) => {
  engine(on, [
    {isError: true, result: "e", text: "Error at line 12: session expired"},
    {isError: true, result: "e", text: "Error at line 40: session expired"},
    {isError: true, result: "e", text: "Error: file not found"},
  ]);
  const first = await $.tool.call({tool: TOOL} as never);
  expect(first.context).toBeUndefined();
  const second = await $.tool.call({tool: TOOL} as never);
  expect(second.context?.join("\n")).toContain("Stop and ask the user");
  const other = await $.tool.call({tool: TOOL} as never);
  expect(other.context).toBeUndefined();
});

test("repeat-error adds its note to a guard's repeated deny", async ($, on) => {
  engine(on, []);
  const command = "grep -rn foo .";
  const first = await $.tool.call({command, tool: "Bash"});
  expect(first.deny).not.toContain("Stop and ask");
  const second = await $.tool.call({command, tool: "Bash"});
  expect(second.deny).toContain("rg -n");
  expect(second.deny).toContain("Stop and ask the user");
});
