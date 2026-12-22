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

// 2026-12-22: an Edit of a command inside a fence lost the * of two globs.
test("plain-md reads an Edit in place, so code around it is kept", async ($, on) => {
  const ran = engine(on);
  const globs = 'node --test "a/*.test.mjs" "b/*.test.mjs"';
  const files: Record<string, string> = {
    "fence.md": "Run **it**:\r\n\r\n```bash\r\nold\r\n```\r\n",
    "indented.md": "1. Run:\n   ```bash\n   old\n   ```\n",
    "inline.md": "| `old` | ok |\n",
    "prose.md": "```\ncode\n```\nold\n",
  };
  on(
    "fs.read",
    (_$, e) =>
      ({value: files[e.path.split(/[\\/]/).at(-1) ?? ""] ?? "{}"}) as never,
  );
  for (const name of ["fence.md", "indented.md", "inline.md"]) {
    await $.tool.call({
      file_path: `D:/a/${name}`,
      new_string: globs,
      old_string: "old",
      tool: "Edit",
    });
  }
  await $.tool.call({
    file_path: "D:/a/prose.md",
    new_string: "a **b** `**c**`",
    old_string: "old",
    tool: "Edit",
  });
  expect(ran).toEqual([globs, globs, globs, "a b `**c**`"]);
});
