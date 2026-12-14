import type {On} from "claude-code";
import {expect, test} from "claude-code/testing";

// The engine beneath the mod runs every file write it is handed and keeps its text.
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

test("plain-md drops bold and italic from a markdown write", async ($, on) => {
  const ran = engine(on);
  for (const content of [
    "Run **this** first.",
    "Run __this__ first.",
    "Run *this* first.",
    "Run _this_ first.",
    "Run ***this*** first.",
  ]) {
    const result = await $.tool.call({
      content,
      file_path: "docs/a.md",
      tool: "Write",
    });
    expect(result.deny).toBeUndefined();
  }
  await $.tool.call({
    file_path: "README.md",
    new_string: "a *b* c `**kept**`",
    old_string: "a b c",
    tool: "Edit",
  });
  expect(ran).toEqual([
    "Run this first.",
    "Run this first.",
    "Run this first.",
    "Run this first.",
    "Run this first.",
    "a b c `**kept**`",
  ]);
});

test("plain-md lets plain markdown, code and other files through unchanged", async ($, on) => {
  const ran = engine(on);
  const texts = [
    "* a bullet\n- another\n\n2 * 3 * 4",
    "Use `**kwargs` and snake_case_names, or src/*.ts globs.",
    "```py\ndef f(**kwargs): return _x_\n```",
  ];
  for (const content of texts) {
    await $.tool.call({content, file_path: "docs/a.md", tool: "Write"});
  }
  await $.tool.call({
    content: "const x = a ** b; // *y*",
    file_path: "a.ts",
    tool: "Write",
  });
  expect(ran).toEqual([...texts, "const x = a ** b; // *y*"]);
});
