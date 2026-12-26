import type {On} from "claude-code";
import {expect, test} from "claude-code/testing";

// The engine beneath the mod runs every Bash call it is handed.
const engine = (on: On) => {
  const ran: string[] = [];
  on("tool.call", {tool: "Bash"}, (_$, e) => {
    ran.push(e.command);
    return {result: "ok"};
  });
  return ran;
};

test("rg-only blocks recursive grep over the whole tree", async ($, on) => {
  const ran = engine(on);
  on("session.cwd", () => ({value: "D:/ws/app"}) as never);
  for (const command of [
    "grep -rn foo .",
    "grep --recursive foo",
    "grep -rn 'two words'",
    "cd src && egrep -Ri foo .",
    "echo $(grep -r foo .)",
    'echo "$(grep -r foo . | head)"',
    "grep -rnE 'foo|bar' .",
    "grep -rn foo ~",
    "grep -rn -e foo -e bar ./",
    "grep -r foo C:/",
    "grep -rn foo D:/ws/app",
    "grep -rn foo 'D:/ws/app'/",
    "grep -rn foo /d/ws/app/",
  ]) {
    const result = await $.tool.call({command, tool: "Bash"});
    expect(result.deny).toContain("rg -n");
  }
  expect(ran).toEqual([]);
});

test("rg-only lets other commands through", async ($, on) => {
  const ran = engine(on);
  on("session.cwd", () => ({value: "D:/ws/app"}) as never);
  const commands = [
    // 2026-12-13 to 12-19: 41 denies, most of them aimed at one subfolder or a few files.
    "grep --recursive foo src",
    "grep -rn 'two words' docs/a.md docs/b.md",
    "grep -rn -A 3 foo src/hooks",
    "grep -rn -e foo -e bar packages/*/src",
    "grep -rn foo -- -r",
    // 2026-12-22: the | inside the quoted pattern was read as a pipe, which left no path.
    "grep -rnlE 'foo|bar' .claude docs README.md",
    'grep -rn "foo;|bar$" src | head',
    // 2026-12-26: a REPL script quotes the root alone, which was read as the whole target.
    "grep -rn foo 'D:/ws/app'/src \"D:/ws/app\"/docs/a.md",
    "grep foo file.txt",
    "cat log | grep -i error",
    "grep -n foo -- -r",
    "grep -rn foo . # allow-grep-r",
    "rg -n foo",
  ];
  for (const command of commands) {
    await $.tool.call({command, tool: "Bash"});
  }
  expect(ran).toEqual(commands);
});
