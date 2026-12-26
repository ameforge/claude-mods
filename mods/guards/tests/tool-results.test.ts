import type {On} from "claude-code";
import {type Engine, expect, test} from "claude-code/testing";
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

// A tool's result row, as the engine keeps it once the mod has read it.
const appended = async ($: Engine, tool: string, content: unknown) => {
  const {message} = await $.session.append({
    door: "tool-result",
    message: {
      content: [{content, tool_use_id: "toolu_1", type: "tool_result"}],
      role: "user",
      type: "user",
    },
    origin: {kind: "tool", tool},
    uuid: "u1",
  });
  return message?.content[0]?.content;
};

// The disk beneath the mod: what it wrote, by folder and file name.
const disk = (on: On, {settings = "{}", isFull = false} = {}) => {
  const files: Record<string, string> = {};
  on("session.cwd", () => ({value: "D:/ws/app"}) as never);
  on("env.get", (_$, e) => ({
    value: e.name === "TEMP" ? "C:\\Temp" : undefined,
  }));
  on("fs.read", () => ({value: settings}) as never);
  on("fs.write", (_$, e) => {
    if (isFull) throw new Error("disk full");
    files[e.path.split(/[\\/]/).slice(-2).join("/")] = e.text;
    return {value: undefined} as never;
  });
  return files;
};

// 2026-12-23 to 12-26: a note did not make them rarer, 380 of 4,970 Poll results were this long.
test("big-output shortens a long REPL or Poll result and saves all of it", async ($, on) => {
  const files = disk(on);
  const image = {source: {data: "aGk=", type: "base64"}, type: "image"};
  const long = `first line\n${"x".repeat(30_000)}\nlast line`;
  for (const tool of ["REPL", "Poll"]) {
    const kept = await appended($, tool, [{text: long, type: "text"}, image]);
    const [text, media] = kept as [{text: string}, unknown];
    expect(text.text.length).toBeLessThan(11_000);
    expect(text.text.startsWith("first line\n")).toBe(true);
    expect(text.text.endsWith("\nlast line")).toBe(true);
    expect(text.text).toContain("C:/Temp/guards-big-output/toolu_1.txt");
    expect(media).toEqual(image);
    expect(files).toEqual({"guards-big-output/toolu_1.txt": long});
    delete files["guards-big-output/toolu_1.txt"];
  }
});

test("big-output leaves no half emoji where it cuts", async ($, on) => {
  disk(on);
  const kept = await appended($, "Poll", `x${"😀".repeat(15_000)}x`);
  expect(JSON.stringify(kept)).not.toContain("\\ud");
});

test("big-output keeps a short result and another tool's result whole", async ($, on) => {
  const files = disk(on);
  const edge = "x".repeat(20_000);
  expect((await appended($, "Poll", edge)) === edge).toBe(true);
  const read = "x".repeat(30_000);
  expect((await appended($, "Read", read)) === read).toBe(true);
  expect(files).toEqual({});
});

test("big-output keeps a long result whole when it cannot be saved", async ($, on) => {
  disk(on, {isFull: true});
  const long = "x".repeat(30_000);
  expect((await appended($, "Poll", long)) === long).toBe(true);
});

test("big-output keeps a long result whole in a repo that switches it off", async ($, on) => {
  const options = {"big-output": "off"};
  disk(on, {
    settings: JSON.stringify({pluginConfigs: {"guards@amemods": {options}}}),
  });
  const long = "x".repeat(30_000);
  expect((await appended($, "Poll", long)) === long).toBe(true);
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

// 2026-12-26: seven test runs sent to a file all failed with this text alone, each for its own reason.
test("repeat-error skips a failure that names no error", async ($, on) => {
  const said = "Exit code 1\nnot found";
  // A Bash call sent by hand, then one sent from a REPL script.
  const mutes = [
    "Exit code 1\n\n\n(Bash returned no output)",
    "<tool_use_error>Exit code 1</tool_use_error>",
  ];
  engine(
    on,
    [...mutes, said].flatMap((text) => {
      const failure = {isError: true, result: "e", text};
      return [failure, failure];
    }),
  );
  for (const _ of mutes) {
    await $.tool.call({tool: TOOL} as never);
    const mute = await $.tool.call({tool: TOOL} as never);
    expect(mute.context).toBeUndefined();
  }
  await $.tool.call({tool: TOOL} as never);
  const named = await $.tool.call({tool: TOOL} as never);
  expect(named.context?.join("\n")).toContain("Change the approach");
});

// 2026-12-26 replay: of 731 failures called repeats, 116 were on another file and 107 ended differently.
test("repeat-error counts the same error text on another file as new", async ($, on) => {
  const failure = {isError: true, result: "e", text: "File does not exist."};
  engine(on, [failure, failure, failure]);
  const read = (file_path: string) =>
    $.tool.call({file_path, tool: TOOL} as never);
  await read("a.ts");
  expect((await read("b.ts")).context).toBeUndefined();
  expect((await read("a.ts")).context?.join("\n")).toContain(
    "Change the approach",
  );
});

test("repeat-error compares the end of a long failure, not only its opening lines", async ($, on) => {
  const opening = "Exit code 1\n" + "a test that passes\n".repeat(30);
  const failure = (end: string) => ({
    isError: true,
    result: "e",
    text: opening + end,
  });
  engine(on, [
    failure("expected ECONNRESET"),
    failure("expected a timeout"),
    failure("expected ECONNRESET"),
  ]);
  await $.tool.call({tool: TOOL} as never);
  const other = await $.tool.call({tool: TOOL} as never);
  expect(other.context).toBeUndefined();
  const again = await $.tool.call({tool: TOOL} as never);
  expect(again.context?.join("\n")).toContain("Change the approach");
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
