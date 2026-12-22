import type {On} from "claude-code";
import {expect, test} from "claude-code/testing";
import {fillsContext} from "../hooks/big-output";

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

// 2026-12-22: all 43 notes of one session were on calls inside a REPL script.
test("big-output leaves a call inside a REPL script alone", () => {
  expect(fillsContext("repl_7ece1bf9", 70_000)).toBe(false);
  expect(fillsContext("toolu_013zPz", 70_000)).toBe(true);
});

// 2026-12-18 to 12-22: 87 of 3,298 Poll results were this long and none got a note.
test("big-output notes a long REPL or Poll result on that loop's next call", async ($, on) => {
  engine(on, [
    {result: "x", text: "x"},
    {result: "x", text: "x"},
    {result: "x", text: "x"},
    {result: "x", text: "x"},
  ]);
  const append = (tool: string, size: number) =>
    $.session.append({
      door: "tool-result",
      message: {
        content: [
          {
            content: [{text: "x".repeat(size), type: "text"}],
            tool_use_id: "toolu_1",
            type: "tool_result",
          },
        ],
        role: "user",
        type: "user",
      },
      origin: {kind: "tool", tool},
      uuid: "u1",
    });
  await append("Read", 30_000);
  await append("Poll", 20_000);
  const fine = await $.tool.call({tool: TOOL} as never);
  expect(fine.context).toBeUndefined();
  for (const tool of ["REPL", "Poll"]) {
    await append(tool, 30_000);
    const noted = await $.tool.call({tool: TOOL} as never);
    expect(noted.context?.join("\n")).toContain(
      `The last ${tool} result was 30000 characters`,
    );
  }
  const once = await $.tool.call({tool: TOOL} as never);
  expect(once.context).toBeUndefined();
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
  expect(second.context?.join("\n")).toContain("Change the approach");
  const other = await $.tool.call({tool: TOOL} as never);
  expect(other.context).toBeUndefined();
});

test("repeat-error adds its note to a guard's repeated deny", async ($, on) => {
  engine(on, []);
  const command = "grep -rn foo .";
  const first = await $.tool.call({command, tool: "Bash"});
  expect(first.deny).not.toContain("Change the approach");
  const other = await $.tool.call({command: "grep -rn bar .", tool: "Bash"});
  expect(other.deny).not.toContain("Change the approach");
  const second = await $.tool.call({command, tool: "Bash"});
  expect(second.deny).toContain("rg -n");
  expect(second.deny).toContain("Change the approach");
});
