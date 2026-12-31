import type {On} from "claude-code";
import {expect, mock, type TestBody, test} from "claude-code/testing";

// How the person typing a slash command reaches command.run.
const typed = {
  origin: {kind: "composer" as const},
  presentation: {columns: 120, isFullscreen: false},
};

type EngineOptions = {
  title?: string;
  // Ticket keys in the conversation's own rows, in order.
  transcriptKeys?: string[];
  // Ticket keys only in injected rows, such as a CLAUDE.md attachment.
  instructionKeys?: string[];
  // The git branch every conversation row records as metadata.
  gitBranch?: string;
  // A command name another plugin already owns.
  takenName?: string;
  env?: Record<string, string>;
  // The only path rg finds the transcript at, when set.
  transcriptAt?: string;
};

// The engine beneath the mod: one session titled `title` whose transcript
// holds the given keys; the slash commands it runs are collected.
const engine = (on: On, options: EngineOptions = {}) => {
  const commands: string[] = [];
  const toasts: string[] = [];
  // /rename with no name stands in for the name Claude Code would pick.
  let currentTitle = options.title ?? "My work";
  on("session.start", (_$, e) => ({cwd: e.cwd}));
  on("command.run", (_$, e) => {
    commands.push([e.command, e.args].filter(Boolean).join(" "));
    if (e.command === "rename" && !e.args) currentTitle = "Picked name";
    return {text: ""};
  });
  on("command.register", (_$, e) => {
    if (e.name === options.takenName) throw new Error(`"/${e.name}" refused`);
    return {value: {command: e.name}};
  });
  on("session.id", () => ({value: "session-1"}));
  on("session.cwd", () => ({value: "D:/ws/demo/.wt/DEMO-1"}));
  on("session.root", () => ({value: "D:/ws/demo"}));
  on("env.get", (_$, e) => ({value: options.env?.[e.name]}));
  on("process.run", (_$, e) => {
    if (
      options.transcriptAt !== undefined &&
      e.argv[e.argv.length - 1] !== options.transcriptAt
    ) {
      return {
        value: {
          exitCode: 2,
          isStderrTruncated: false,
          isStdoutTruncated: false,
          stderr: "no such file",
          stdout: "",
        },
      };
    }
    const transcript = [
      ...(options.transcriptKeys ?? []).map((key) =>
        JSON.stringify({
          gitBranch: options.gitBranch,
          message: {content: key},
          type: "user",
        }),
      ),
      ...(options.instructionKeys ?? []).map((key) =>
        JSON.stringify({content: key, type: "attachment"}),
      ),
      JSON.stringify({customTitle: currentTitle, type: "custom-title"}),
    ];
    // rg as the mod runs it: the rows matching `-e`.
    const pattern = new RegExp(String(e.argv[e.argv.indexOf("-e") + 1]));
    return {
      value: {
        exitCode: 0,
        isStderrTruncated: false,
        isStdoutTruncated: false,
        stderr: "",
        stdout: transcript.filter((row) => pattern.test(row)).join("\n"),
      },
    };
  });
  on("ui.toast", (_$, e) => {
    toasts.push(e.text);
    return {value: undefined};
  });
  on("ui.log", () => ({value: undefined}));
  return {commands, toasts};
};

const thrice = (key: string) => [key, key, key];

const runCommand = async (
  $: Parameters<TestBody>[0],
  clock: ReturnType<typeof mock.clock>,
  args = "",
) => {
  await $.session.start({
    cwd: "D:/ws/demo",
    isInteractive: true,
    surface: null,
  });
  await $.command.run({args, command: "rename-jira-stamp", ...typed});
  await clock.advance(1);
};

for (const [title, args, expected] of [
  [
    "spec-1-integration-band-topics",
    "",
    /^rename spec-1-integration-band-topics_\d{8}_\d{6}$/,
  ],
  [
    "release-20261208_20261208_101500",
    "",
    /^rename release-20261208_\d{8}_\d{6}$/,
  ],
  ["My work", "DEMO-101 spec", /^rename DEMO-101 spec_\d{8}_\d{6}$/],
  ["My work", "", /^rename My work_\d{8}_\d{6}$/],
  ["", "", /^rename Picked name_\d{8}_\d{6}$/],
] as const) {
  test(`/rename-jira-stamp ${args} on "${title}" stamps the name`, async ($, on) => {
    const clock = mock.clock(on);
    const {commands} = engine(on, {title});
    await runCommand($, clock, args);
    expect(commands[commands.length - 1]).toMatch(expected);
  });
}

test("names the ticket the conversation mentions most, without asking Claude Code for a name", async ($, on) => {
  const clock = mock.clock(on);
  const {commands} = engine(on, {
    title: "",
    transcriptKeys: [
      "DEMO-404",
      "DEMO-202",
      "UTF-8",
      "UTF-8",
      "UTF-8",
      "DEMO-202",
      "DEMO-202",
    ],
  });
  await runCommand($, clock);
  expect(commands).toHaveLength(1);
  expect(commands[0]).toMatch(/^rename DEMO-202_\d{8}_\d{6}$/);
});

test("a test case id like P1-AP-03 is not a ticket, however often it comes up", async ($, on) => {
  const clock = mock.clock(on);
  const {commands} = engine(on, {
    title: "AP-03_20261130_145328",
    transcriptKeys: ["P1-AP-03", "P1-AP-03", "P1-AP-03", ...thrice("DEMO-202")],
  });
  await runCommand($, clock);
  expect(commands[0]).toMatch(/^rename DEMO-202_\d{8}_\d{6}$/);
});

test("a name typed with /rename beats the ticket the conversation names most", async ($, on) => {
  const clock = mock.clock(on);
  const {commands} = engine(on, {
    title: "DEMO-101",
    transcriptKeys: ["DEMO-202", "DEMO-202"],
  });
  await runCommand($, clock);
  expect(commands[0]).toMatch(/^rename DEMO-101_\d{8}_\d{6}$/);
});

test("ignores a ticket key that only the injected instructions name", async ($, on) => {
  const clock = mock.clock(on);
  const {commands} = engine(on, {
    instructionKeys: ["DEMO-505", "DEMO-505", "DEMO-505"],
    title: "My work",
  });
  await runCommand($, clock);
  expect(commands[commands.length - 1]).toMatch(/^rename My work_\d{8}_\d{6}$/);
});

test("ignores the ticket in the git branch every row records", async ($, on) => {
  const clock = mock.clock(on);
  const {commands} = engine(on, {
    gitBranch: "fix/DEMO-606",
    title: "",
    transcriptKeys: thrice("DEMO-707"),
  });
  await runCommand($, clock);
  expect(commands[0]).toMatch(/^rename DEMO-707_\d{8}_\d{6}$/);
});

test("a taken command name is a toast, not a failed session start", async ($, on) => {
  mock.clock(on);
  const {toasts} = engine(on, {takenName: "rename-jira-stamp"});
  await $.session.start({
    cwd: "D:/ws/demo",
    isInteractive: true,
    surface: null,
  });
  expect(toasts[0]).toContain("could not register");
});

test("reads the transcript under CLAUDE_CONFIG_DIR", async ($, on) => {
  const clock = mock.clock(on);
  const {commands} = engine(on, {
    env: {CLAUDE_CONFIG_DIR: "C:/cfg", USERPROFILE: "C:/Users/me"},
    title: "",
    transcriptAt: "C:/cfg/projects/D--ws-demo/session-1.jsonl",
    transcriptKeys: thrice("DEMO-808"),
  });
  await runCommand($, clock);
  expect(commands[0]).toMatch(/^rename DEMO-808_\d{8}_\d{6}$/);
});

test("a stamped ticket name the conversation still names carries over", async ($, on) => {
  const clock = mock.clock(on);
  const {commands} = engine(on, {
    title: "DEMO-101_20261015_150400",
    transcriptKeys: ["DEMO-101"],
  });
  await runCommand($, clock);
  expect(commands[0]).toMatch(/^rename DEMO-101_\d{8}_\d{6}$/);
});

for (const title of [
  "Z0-9_20261204_085100",
  "SAA-03_20261129_105200",
  "DEMO-303_2026-10-15 13:04",
]) {
  test(`a stamped key name the conversation never names, ${title}, is not carried over`, async ($, on) => {
    const clock = mock.clock(on);
    const {commands} = engine(on, {title});
    await runCommand($, clock);
    expect(commands[0]).toBe("rename");
    expect(commands[1]).toMatch(/^rename Picked name_\d{8}_\d{6}$/);
  });
}

for (const [name, transcriptKeys] of [
  [
    "inside a longer word",
    [
      ...thrice("62T8-2Tj"),
      ...thrice("vi_VN-25hours"),
      ...thrice("a-zA-Z0-9"),
      ...thrice("DEMO-1_20261216_110506"),
    ],
  ],
  [
    "a placeholder from docs or tests",
    [
      ...thrice("PROJ-1"),
      ...thrice("PROJ-123"),
      ...thrice("ABC-202"),
      ...thrice("GPL-2"),
    ],
  ],
  ["named under three times", ["DEMO-206", "DEMO-206"]],
] as const) {
  test(`a key ${name} does not name the conversation`, async ($, on) => {
    const clock = mock.clock(on);
    const {commands} = engine(on, {
      title: "",
      transcriptKeys: [...transcriptKeys],
    });
    await runCommand($, clock);
    expect(commands[commands.length - 1]).toMatch(
      /^rename Picked name_\d{8}_\d{6}$/,
    );
  });
}
