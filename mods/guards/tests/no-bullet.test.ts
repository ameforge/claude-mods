import type {On} from "claude-code";
import {expect, test} from "claude-code/testing";

const BULLET = "\u{2022}";

const engine = (on: On) => {
  const ran: string[] = [];
  on("tool.call", (_$, e) => {
    ran.push(
      e.tool === "Write"
        ? e.content
        : e.tool === "Edit"
          ? e.new_string
          : e.tool,
    );
    return {result: "ok"};
  });
  return ran;
};

test("no-bullet denies a bullet inside a line, in any file", async ($, on) => {
  const ran = engine(on);
  const write = await $.tool.call({
    content: `const label = "${BULLET} 5";`,
    file_path: "hub/hub.js",
    tool: "Write",
  });
  expect(write.deny).toContain(`No ${BULLET} character`);
  const edit = await $.tool.call({
    file_path: "README.md",
    new_string: `one ${BULLET} two`,
    old_string: "- one",
    tool: "Edit",
  });
  expect(edit.deny).toContain(`No ${BULLET} character`);
  const code = await $.tool.call({
    content: `${BULLET} a list item`,
    file_path: "notes.txt",
    tool: "Write",
  });
  expect(code.deny).toContain(`No ${BULLET} character`);
  expect(ran).toEqual([]);
});

// 2026-12-13 to 12-19: 11 denies, mostly memory files, each costing the agent a second write.
test("no-bullet turns a bullet that opens a markdown line into a dash", async ($, on) => {
  const ran = engine(on);
  await $.tool.call({
    content: `# List\n${BULLET} one\n  ${BULLET}two`,
    file_path: "memory/a.md",
    tool: "Write",
  });
  await $.tool.call({
    file_path: "README.md",
    new_string: `${BULLET} **one**`,
    old_string: "- one",
    tool: "Edit",
  });
  expect(ran).toEqual(["# List\n- one\n  - two", "- one"]);
});

test("no-bullet lets text without the bullet through", async ($, on) => {
  const ran = engine(on);
  await $.tool.call({
    content: "- a list item\n✓ chosen",
    file_path: "a.md",
    tool: "Write",
  });
  expect(ran).toEqual(["- a list item\n✓ chosen"]);
});
