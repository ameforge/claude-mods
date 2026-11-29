import type {On, SessionMessage} from "claude-code";
import {
  expect,
  mock,
  type Plugin,
  type TestBody,
  test,
} from "claude-code/testing";

const MINUTE = 60_000;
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
  isCommandRefused?: boolean;
  refusedCommand?: string;
  // A command name another plugin already owns.
  takenName?: string;
  contextTokens?: number;
  forkText?: string;
  // Cache tokens each fork reads; 0 leaves the cold time where it was.
  forkCacheRead?: number;
  stored?: Record<string, unknown>;
  env?: Record<string, string>;
  // The only path rg finds the transcript at, when set.
  transcriptAt?: string;
  // Runs while the fork is answering, as a person typing meanwhile.
  duringFork?: () => Promise<void>;
  // What $.session.messages() holds, as a resumed session loaded it.
  messages?: SessionMessage[];
  // Haiku's reply to $.model.complete: its text, a reason it gave none, or a
  // rejection.
  completeReply?: {text: string} | "api-error" | "reject";
};

// rg over `transcript` as the mod runs it: the rows matching `-e`, or with
// `-n -o` each match as `<row>:<match>`.
const rg = (argv: readonly string[], transcript: string) => {
  const pattern = new RegExp(String(argv[argv.indexOf("-e") + 1]), "g");
  return transcript
    .split("\n")
    .flatMap((row, i) =>
      argv.includes("-o")
        ? [...row.matchAll(pattern)].map(([match]) => `${i + 1}:${match}`)
        : row.match(pattern)
          ? [row]
          : [],
    )
    .join("\n");
};

// The engine beneath the mod: one session titled `title`, a transcript tail of
// `tail` (or what it returns at each read); the store, status lines, slash commands and the prompts that reach
// the model are collected.
const engine = (
  on: On,
  tail: string | (() => string),
  options: EngineOptions = {},
) => {
  const {
    title = "My work",
    isCommandRefused = false,
    contextTokens = 120_000,
    forkText = "handoff body",
  } = options;
  const store = new Map<string, unknown>(Object.entries(options.stored ?? {}));
  const statuses: (string | undefined)[] = [];
  const commands: string[] = [];
  const prompts: string[] = [];
  const forks: string[] = [];
  const notices: string[] = [];
  // /clear opens a new conversation under a new id.
  let sessionId = "session-1";
  // /rename with no name stands in for the name Claude Code would pick.
  let currentTitle = title;
  on("session.append", (_$, e, next) => {
    notices.push(
      e.message.content
        .map((block) => String((block as {text?: string}).text ?? ""))
        .join(""),
    );
    return next(e);
  });
  on("session.start", (_$, e) => ({cwd: e.cwd}));
  on("turn.start", (_$, e) => ({turnId: e.turnId}));
  on("turn.complete", (_$, e) => ({text: e.answer}));
  on("prompt.submit", (_$, e) => {
    prompts.push(e.text);
    return {text: e.text};
  });
  on("command.run", (_$, e) => {
    if (isCommandRefused || e.command === options.refusedCommand)
      throw new Error("refused");
    commands.push([e.command, e.args].filter(Boolean).join(" "));
    if (e.command === "clear") sessionId = "session-2";
    if (e.command === "rename" && !e.args) currentTitle = "Picked name";
    return {text: ""};
  });
  on("command.register", (_$, e) => {
    if (e.name === options.takenName) throw new Error(`"/${e.name}" refused`);
    return {value: {command: e.name}};
  });
  on("session.id", () => ({value: sessionId}));
  on("session.cwd", () => ({value: "D:/ws/demo/.wt/ABC-1"}));
  on("session.root", () => ({value: "D:/ws/demo"}));
  on("session.usage", () => ({
    value: {
      context: {tokens: contextTokens, window: 1_000_000},
      rateLimits: [],
      startedAt: 0,
    },
  }));
  on("env.get", (_$, e) => ({value: options.env?.[e.name]}));
  on("store.get", (_$, e) => ({value: store.get(e.key)}));
  on("store.set", (_$, e) => {
    store.set(e.key, e.value);
    return {value: undefined};
  });
  on("store.delete", (_$, e) => {
    store.delete(e.key);
    return {value: undefined};
  });
  on("store.keys", () => ({value: [...store.keys()]}));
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
      typeof tail === "string" ? tail : tail(),
    ].join("\n");
    return {
      value: {
        exitCode: 0,
        isStderrTruncated: false,
        isStdoutTruncated: false,
        stderr: "",
        stdout: rg(e.argv, transcript),
      },
    };
  });
  on("fs.read", () => {
    throw new Error("no such file");
  });
  on("model.fork", async (_$, e) => {
    forks.push(String(e.prompt));
    await options.duringFork?.();
    return {
      value: {
        isAnswered: true,
        text: forkText,
        usage: {
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: options.forkCacheRead ?? 0,
          input_tokens: 0,
          output_tokens: 0,
        },
      },
    };
  });
  on("session.messages", () => ({
    value: options.messages ?? [],
  }));
  const completions: {model: string; prompt: string}[] = [];
  on("model.complete", (_$, e) => {
    completions.push({model: e.model, prompt: e.prompt});
    const reply = options.completeReply ?? {text: "rebuilt body"};
    if (reply === "reject") throw new Error("model blocked");
    const usage = {
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      input_tokens: 0,
      output_tokens: 0,
    };
    return {
      value:
        typeof reply !== "string"
          ? {isAnswered: true as const, text: reply.text, usage}
          : {
              error: "invalid_request" as const,
              isAnswered: false as const,
              reason: reply,
              status: 400,
              usage,
            },
    };
  });
  on("ui.status", (_$, e) => {
    statuses.push(e.text);
    return {value: undefined};
  });
  on("ui.toast", () => ({value: undefined}));
  const logs: string[] = [];
  on("ui.log", (_$, e) => {
    logs.push(e.text);
    return {value: undefined};
  });
  return {
    commands,
    completions,
    forks,
    logs,
    notices,
    prompts,
    statuses,
    store,
  };
};

const cacheWrite = (tier: "1h" | "5m") => {
  return JSON.stringify({
    message: {
      usage: {
        cache_creation: {
          ephemeral_1h_input_tokens: tier === "1h" ? 5000 : 0,
          ephemeral_5m_input_tokens: tier === "5m" ? 5000 : 0,
        },
      },
    },
    type: "assistant",
  });
};

const oneTurn = async ($: Parameters<TestBody>[0]) => {
  await $.session.start({
    cwd: "D:/ws/demo",
    isInteractive: true,
    surface: null,
  });
  await $.turn.start({text: "build the mod", turnId: "t1"});
  await $.turn.complete({
    answer: "done",
    durationMs: 1000,
    isAborted: false,
    reason: "answer",
    turnId: "t1",
  });
};

test("writes the handoff, then opens a new named conversation once the refreshed cache is cold", async ($, on) => {
  const clock = mock.clock(on);
  const {store, commands, prompts, notices} = engine(on, cacheWrite("1h"));
  await oneTurn($);

  await clock.advance(53 * MINUTE);
  expect(store.size).toBe(0);

  await clock.advance(2 * MINUTE);
  expect(store.size).toBe(1);
  expect(JSON.stringify(store.get("handoff:session-1"))).toContain(
    "handoff body",
  );

  // The fork at 54 minutes kept the cache warm until 114.
  await clock.advance(58 * MINUTE);
  expect(commands.length).toBe(0);

  await clock.advance(2 * MINUTE);
  expect(commands[0]).toBe("clear");
  expect(commands[1]).toMatch(/^rename My work_\d{8}_\d{6}$/);
  // The person sees the handoff on the cleared screen before typing.
  expect(notices.length).toBe(1);
  expect(notices[0]).toContain("handoff body");
  expect(notices[0]).toContain("claude --resume session-1");
  // Kept under the new conversation's id, so a restart before the first
  // prompt still finds it.
  expect([...store.keys()]).toEqual(["handoff:session-2"]);
  expect(store.get("handoff:session-2")).toMatchObject({
    fromSessionId: "session-1",
  });

  await clock.advance(3 * 60 * MINUTE);
  expect(commands.length).toBe(2);

  await $.prompt.submit({
    origin: {kind: "plugin", name: "notifier"},
    text: "a notice",
    wait: false,
  });
  expect(prompts[0]).toBe("a notice");
  expect(store.size).toBe(1);

  // A phone bridge relays the person's own words with asUser.
  await $.prompt.submit({
    origin: {asUser: true, kind: "plugin", name: "orregram"},
    text: "carry on",
    wait: false,
  });
  expect(prompts[1]).toContain("handoff body");
  expect(prompts[1]).toContain("claude --resume session-1");
  expect(prompts[1]).toEndWith("carry on");
  expect(store.size).toBe(0);

  await $.prompt.submit({
    origin: {kind: "composer"},
    text: "and then",
    wait: false,
  });
  expect(prompts[2]).toBe("and then");
});

// Stands in for cache-keepalive: one refresh fork 55 minutes after a turn.
const keepalive: Plugin = {
  name: "keepalive-stub",
  register(on) {
    on("turn.complete", ($, e, next) => {
      const timer = $.clock.every(55 * 60_000, () => {
        timer.cancel();
        void $.model.fork({prompt: "Keep-alive ping"});
      });
      return next(e);
    });
  },
};

test(
  "a fork another plugin makes at 55 minutes moves the cold time to 115",
  {plugins: [keepalive]},
  async ($, on) => {
    const clock = mock.clock(on);
    const {commands, forks, store} = engine(on, cacheWrite("1h"), {
      forkCacheRead: 90_000,
    });
    await oneTurn($);
    await clock.advance(55 * MINUTE);
    expect(store.size).toBe(1);
    expect(forks.length).toBe(2);

    await clock.advance(59 * MINUTE + 30_000);
    expect(commands.length).toBe(0);

    await clock.advance(MINUTE);
    expect(commands[0]).toBe("clear");
  },
);

// A conversation handed off again keeps one stamp, whatever earlier
// handoffs left on its title.
for (const title of [
  "ABC-303_20261015_150400",
  "ABC-303_2026-10-15 13:04",
  "ABC-303_20261015_150400_20261015_170400",
]) {
  test(`replaces the stamp on "${title}" instead of adding another`, async ($, on) => {
    const clock = mock.clock(on);
    const {commands} = engine(on, cacheWrite("1h"), {title});
    await oneTurn($);
    await clock.advance(2 * 60 * MINUTE);
    expect(commands[1]).toMatch(/^rename ABC-303_\d{8}_\d{6}$/);
  });
}

test("lets Claude Code name an unnamed conversation before the clear", async ($, on) => {
  const clock = mock.clock(on);
  const {commands} = engine(on, cacheWrite("1h"), {title: ""});
  await oneTurn($);

  await clock.advance(2 * 60 * MINUTE);
  expect(commands[0]).toBe("rename");
  expect(commands[1]).toBe("clear");
  expect(commands[2]).toMatch(/^rename Picked name_\d{8}_\d{6}$/);
});

test("sits out a conversation under 50k tokens", async ($, on) => {
  const clock = mock.clock(on);
  const {forks, statuses, commands, logs} = engine(on, cacheWrite("1h"), {
    contextTokens: 20_000,
  });
  await oneTurn($);

  await clock.advance(3 * 60 * MINUTE);
  expect(forks.length).toBe(0);
  expect(commands.length).toBe(0);
  expect(statuses.length).toBe(0);

  // Back after the cache went cold: the transcript says why nothing happened.
  await $.turn.start({text: "again", turnId: "t2"});
  expect(logs).toEqual([
    "cache-handoff: 180 minute idle gap, no handoff: context 20k tokens, under 50k",
  ]);
});

test("names a turn that never completed when a later turn starts after the TTL", async ($, on) => {
  const clock = mock.clock(on);
  const {forks, logs} = engine(on, cacheWrite("1h"));
  await oneTurn($);
  await $.turn.start({text: "long job", turnId: "t2"});

  await clock.advance(2 * 60 * MINUTE);
  expect(forks.length).toBe(0);

  await $.turn.start({text: "again", turnId: "t3"});
  expect(logs).toEqual([
    "cache-handoff: 120 minute idle gap, no handoff: the previous turn never completed",
  ]);
});

test("logs no idle gap when the person is back before the TTL", async ($, on) => {
  const clock = mock.clock(on);
  const {logs} = engine(on, cacheWrite("1h"), {contextTokens: 20_000});
  await oneTurn($);

  await clock.advance(30 * MINUTE);
  await $.turn.start({text: "again", turnId: "t2"});
  expect(logs).toEqual([]);
});

test("keeps nothing and does nothing at cold when the work is finished", async ($, on) => {
  const clock = mock.clock(on);
  const {forks, store, statuses, commands} = engine(on, cacheWrite("1h"), {
    forkText: "NO_HANDOFF",
  });
  await oneTurn($);

  await clock.advance(3 * 60 * MINUTE);
  expect(forks.length).toBe(1);
  expect(store.size).toBe(0);
  expect(commands.length).toBe(0);
  expect(statuses.length).toBe(0);
});

test("pins the notice when the new conversation is refused", async ($, on) => {
  const clock = mock.clock(on);
  const {statuses} = engine(on, cacheWrite("1h"), {isCommandRefused: true});
  await oneTurn($);

  await clock.advance(2 * 60 * MINUTE);
  expect(statuses.length).toBe(1);
  expect(statuses[0]).toContain("/handoff now");
});

test("a refused rename leaves the new conversation unnamed and still carries the handoff", async ($, on) => {
  const clock = mock.clock(on);
  const {statuses, commands, prompts} = engine(on, cacheWrite("1h"), {
    refusedCommand: "rename",
  });
  await oneTurn($);

  await clock.advance(2 * 60 * MINUTE);
  expect(commands).toEqual(["clear"]);
  expect(statuses[0]).toContain("Continued from the handoff");

  await $.prompt.submit({
    origin: {kind: "composer"},
    text: "carry on",
    wait: false,
  });
  expect(prompts[0]).toContain("handoff body");
});

test("does nothing at all on the 5 minute cache tier", async ($, on) => {
  const clock = mock.clock(on);
  const {store, statuses, commands, forks} = engine(on, cacheWrite("5m"));
  await oneTurn($);

  await clock.advance(2 * 60 * MINUTE);
  expect(forks.length).toBe(0);
  expect(store.size).toBe(0);
  expect(commands.length).toBe(0);
  expect(statuses.length).toBe(0);
});

test("reads the cache tier from the transcript under CLAUDE_CONFIG_DIR", async ($, on) => {
  const clock = mock.clock(on);
  const {forks} = engine(on, cacheWrite("5m"), {
    env: {CLAUDE_CONFIG_DIR: "C:/cfg", USERPROFILE: "C:/Users/me"},
    transcriptAt: "C:/cfg/projects/D--ws-demo/session-1.jsonl",
  });
  await oneTurn($);

  await clock.advance(2 * 60 * MINUTE);
  expect(forks.length).toBe(0);
});

test("a subagent's newer 1h write does not hide the main thread's 5m tier", async ($, on) => {
  const clock = mock.clock(on);
  const sidechain = cacheWrite("1h").replace("{", '{"isSidechain":true,');
  const {forks, statuses} = engine(on, `${cacheWrite("5m")}\n${sidechain}`);
  await oneTurn($);

  await clock.advance(2 * 60 * MINUTE);
  expect(forks.length).toBe(0);
  expect(statuses.length).toBe(0);
});

test("a 5 minute tier seen only at the handoff mark ends the gap quietly", async ($, on) => {
  const clock = mock.clock(on);
  // The turn's cache write reaches the transcript only after its end.
  let tail = "";
  const {store, statuses, commands, forks} = engine(on, () => tail);
  await oneTurn($);
  tail = cacheWrite("5m");

  await clock.advance(2 * 60 * MINUTE);
  expect(forks.length).toBe(0);
  expect(store.size).toBe(0);
  expect(commands.length).toBe(0);
  expect(statuses.length).toBe(0);
});

test("a machine that slept past cold writes no handoff and shows the notice", async ($, on) => {
  const clock = mock.clock(on);
  // A 15s cache under the 30s poll: the first poll after the turn is already
  // past cold, as the first one after a suspended laptop wakes is.
  const env = {CACHE_HANDOFF_LEAD_MIN: "0.2", CACHE_HANDOFF_TTL_MIN: "0.25"};
  const {store, statuses, commands, forks} = engine(on, cacheWrite("1h"), {
    env,
  });
  await oneTurn($);

  await clock.advance(MINUTE);
  expect(forks.length).toBe(0);
  expect(store.size).toBe(0);
  expect(commands.length).toBe(0);
  expect(statuses[0]).toContain("/clear first");
});

test("a prompt typed while the handoff forks keeps no handoff and clears nothing", async ($, on) => {
  const clock = mock.clock(on);
  const {store, statuses, commands, forks} = engine(on, cacheWrite("1h"), {
    duringFork: async () => {
      await $.prompt.submit({
        origin: {kind: "composer"},
        text: "back already",
        wait: false,
      });
    },
  });
  await oneTurn($);

  await clock.advance(2 * 60 * MINUTE);
  expect(forks.length).toBe(1);
  expect(store.size).toBe(0);
  expect(commands.length).toBe(0);
  expect(statuses.length).toBe(0);
});

test("a prompt in the old conversation drops its stored handoff", async ($, on) => {
  const clock = mock.clock(on);
  const {store} = engine(on, cacheWrite("1h"));
  await oneTurn($);

  await clock.advance(60 * MINUTE);
  expect(store.size).toBe(1);

  await $.turn.start({text: "back before cold", turnId: "t2"});
  expect(store.size).toBe(0);
});

test(
  "only pins the notice with coldAction notice",
  {options: {coldAction: "notice"}},
  async ($, on) => {
    const clock = mock.clock(on);
    const {statuses, commands} = engine(on, cacheWrite("1h"));
    await oneTurn($);

    await clock.advance(2 * 60 * MINUTE);
    expect(commands.length).toBe(0);
    expect(statuses[0]).toContain("continue from the handoff of");
  },
);

test(
  "does nothing once cold with coldAction off",
  {options: {coldAction: "off"}},
  async ($, on) => {
    const clock = mock.clock(on);
    const {store, statuses, commands} = engine(on, cacheWrite("1h"));
    await oneTurn($);

    await clock.advance(3 * 60 * MINUTE);
    expect(store.size).toBe(1);
    expect(statuses.length).toBe(0);
    expect(commands.length).toBe(0);
  },
);

test("/handoff off sits out the next gap", async ($, on) => {
  const clock = mock.clock(on);
  const {forks, commands} = engine(on, cacheWrite("1h"));
  await $.session.start({
    cwd: "D:/ws/demo",
    isInteractive: true,
    surface: null,
  });
  await $.command.run({args: "off", command: "handoff", ...typed});
  await $.turn.start({text: "build the mod", turnId: "t1"});
  await $.turn.complete({
    answer: "done",
    durationMs: 1000,
    isAborted: false,
    reason: "answer",
    turnId: "t1",
  });

  await clock.advance(3 * 60 * MINUTE);
  expect(forks.length).toBe(0);
  expect(commands.length).toBe(0);
});

test("a resumed session with a stored handoff offers it, and /handoff now opens it", async ($, on) => {
  const clock = mock.clock(on, {now: 10 * MINUTE});
  const {statuses, commands, prompts, store} = engine(on, cacheWrite("1h"), {
    stored: {
      "handoff:session-1": {
        cwd: "D:/ws/demo",
        text: "stored body",
        writtenAt: 5 * MINUTE,
      },
    },
  });
  await $.session.start({
    cwd: "D:/ws/demo",
    isInteractive: true,
    surface: null,
  });
  expect(statuses[0]).toContain("/handoff now");

  const answer = await $.command.run({
    args: "now",
    command: "handoff",
    ...typed,
  });
  expect(answer.text).toContain("Opening a new conversation");
  await clock.advance(1);
  expect(commands[0]).toBe("clear");

  await $.prompt.submit({origin: {kind: "composer"}, text: "go", wait: false});
  expect(prompts[0]).toContain("stored body");
  expect(store.size).toBe(0);
});

test("the cold handoff names the new conversation after the ticket too", async ($, on) => {
  const clock = mock.clock(on);
  const {commands} = engine(on, cacheWrite("1h"), {
    title: "block-company-login-decision",
    transcriptKeys: ["ABC-202"],
  });
  await oneTurn($);
  await clock.advance(2 * 60 * MINUTE);
  expect(commands[0]).toBe("clear");
  expect(commands[1]).toMatch(/^rename ABC-202_\d{8}_\d{6}$/);
});

// The ticket rules /rename-jira-stamp shares: the key named most, the first on a
// tie, with standards, injected instructions and the git branch skipped.
const ticketCases: [string, EngineOptions, RegExp][] = [
  [
    "the key mentioned most",
    {
      transcriptKeys: [
        "ABC-404",
        "ABC-202",
        "UTF-8",
        "UTF-8",
        "UTF-8",
        "ABC-202",
      ],
    },
    /^rename ABC-202_\d{8}_\d{6}$/,
  ],
  [
    "the old name over a key only the instructions name",
    {instructionKeys: ["ABC-505", "ABC-505"], transcriptKeys: []},
    /^rename My work_\d{8}_\d{6}$/,
  ],
  [
    "the conversation's key over the git branch's",
    {gitBranch: "fix/ABC-606", transcriptKeys: ["ABC-707"]},
    /^rename ABC-707_\d{8}_\d{6}$/,
  ],
];
for (const [name, options, expected] of ticketCases) {
  test(`the cold handoff names the new conversation after ${name}`, async ($, on) => {
    const clock = mock.clock(on);
    const {commands} = engine(on, cacheWrite("1h"), options);
    await oneTurn($);
    await clock.advance(2 * 60 * MINUTE);
    expect(commands[1]).toMatch(expected);
  });
}

test("a new conversation restarted before its first prompt shows the handoff and still carries it", async ($, on) => {
  mock.clock(on, {now: 10 * MINUTE});
  const {statuses, notices, commands, prompts, store} = engine(
    on,
    cacheWrite("1h"),
    {
      stored: {
        "handoff:session-1": {
          cwd: "D:/ws/demo",
          fromSessionId: "session-0",
          text: "carried body",
          writtenAt: 5 * MINUTE,
        },
      },
    },
  );
  await $.session.start({
    cwd: "D:/ws/demo",
    isInteractive: true,
    surface: null,
  });
  expect(notices.length).toBe(1);
  expect(notices[0]).toContain("carried body");
  expect(statuses[0]).toContain("Your next prompt includes it");
  // Dated, since a restart may come the next day.
  expect(statuses[0]).toMatch(/handoff of \d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
  expect(statuses[0]).toContain("/handoff shows it");

  // A resumed screen may not redraw the notice, so /handoff prints it.
  const shown = await $.command.run({args: "", command: "handoff", ...typed});
  expect(shown.text).toContain("carried body");
  expect(store.size).toBe(1);

  await $.prompt.submit({origin: {kind: "composer"}, text: "go", wait: false});
  expect(commands.length).toBe(0);
  expect(prompts[0]).toContain("carried body");
  expect(prompts[0]).toContain("claude --resume session-0");
  expect(prompts[0]).toEndWith("go");
  expect(store.size).toBe(0);
});

test("a taken /handoff falls back to /cache-handoff and session.start runs on", async ($, on) => {
  mock.clock(on, {now: 10 * MINUTE});
  const {statuses} = engine(on, cacheWrite("1h"), {
    stored: {
      "handoff:session-1": {
        cwd: "D:/ws/demo",
        text: "stored body",
        writtenAt: 5 * MINUTE,
      },
    },
    takenName: "handoff",
  });
  await $.session.start({
    cwd: "D:/ws/demo",
    isInteractive: true,
    surface: null,
  });
  expect(statuses[0]).toContain("/cache-handoff now");

  const answer = await $.command.run({
    args: "",
    command: "cache-handoff",
    ...typed,
  });
  expect(answer.text).toContain("Usage: /cache-handoff off | on | now");
});

// A resumed session whose last reply ended at 09:00 UTC with `tokens` of
// context, its cache write on a 1h tier, and one subagent reply after it.
const LAST_REPLY_AT = Date.parse("2026-11-28T09:00:00.000Z");
const lastReply = (tokens: number) =>
  [
    JSON.stringify({
      isSidechain: false,
      message: {
        usage: {
          cache_creation: {ephemeral_1h_input_tokens: 500},
          cache_creation_input_tokens: 500,
          cache_read_input_tokens: tokens - 502,
          input_tokens: 2,
        },
      },
      timestamp: "2026-11-28T09:00:00.000Z",
      type: "assistant",
    }),
    JSON.stringify({
      isSidechain: true,
      message: {usage: {input_tokens: 9}},
      timestamp: "2026-11-28T09:30:00.000Z",
      type: "assistant",
    }),
  ].join("\n");

const resumed: SessionMessage[] = [
  {role: "user", text: "old work before the compaction", toolUses: []},
  {
    role: "user",
    text: "This session is being continued from a previous conversation that ran out of context. Summary: the mod.",
    toolUses: [],
  },
  {
    role: "assistant",
    text: "Reading the hook.",
    toolUses: [
      {
        input: {file_path: "hooks/register.ts"},
        text: "line one\nline two",
        tool: "Read",
        tool_use_id: "u1",
      },
    ],
  },
  {role: "user", text: "ship it", toolUses: []},
];

const resume = async (
  $: Parameters<TestBody>[0],
  clock: {advance: (ms: number) => Promise<void>},
) => {
  await $.session.start({
    cwd: "D:/ws/demo",
    isInteractive: true,
    surface: null,
  });
  await clock.advance(1);
};

test("a resumed cold session of 50k or more gets a Haiku handoff and opens a new conversation from it", async ($, on) => {
  const clock = mock.clock(on, {now: LAST_REPLY_AT + 20 * 60 * MINUTE});
  const {completions, statuses, commands, prompts} = engine(
    on,
    lastReply(80_000),
    {messages: resumed},
  );
  await resume($, clock);

  expect(completions.length).toBe(1);
  expect(completions[0]?.model).toBe("haiku");
  const sent = completions[0]?.prompt ?? "";
  expect(sent).not.toContain("old work before the compaction");
  expect(sent).toContain("Summary: the mod.");
  expect(sent).toContain(
    '[Read {"file_path":"hooks/register.ts"}] -> line one line two',
  );
  expect(sent).toContain("User: ship it");
  expect(statuses[0]).toContain("building a handoff from the transcript");
  expect(commands[0]).toBe("clear");

  await $.prompt.submit({origin: {kind: "composer"}, text: "go", wait: false});
  expect(prompts[0]).toContain("rebuilt body");
  expect(prompts[0]).toContain("claude --resume session-1");
});

const quietCases: [string, number, number][] = [
  ["a session resumed while its cache is warm", 30 * MINUTE, 80_000],
  ["a cold session under 50k", 20 * 60 * MINUTE, 20_000],
];
for (const [name, gap, tokens] of quietCases) {
  test(`builds no handoff for ${name}`, async ($, on) => {
    const clock = mock.clock(on, {now: LAST_REPLY_AT + gap});
    const {completions, statuses, store} = engine(on, lastReply(tokens), {
      messages: resumed,
    });
    await resume($, clock);
    expect(completions.length).toBe(0);
    expect(statuses.length).toBe(0);
    expect(store.size).toBe(0);
  });
}

test("builds no handoff for a new session with no reply yet", async ($, on) => {
  const clock = mock.clock(on, {now: LAST_REPLY_AT + 20 * 60 * MINUTE});
  const {completions, statuses} = engine(on, "", {messages: resumed});
  await resume($, clock);
  expect(completions.length).toBe(0);
  expect(statuses.length).toBe(0);
});

for (const reply of ["api-error", "reject"] as const) {
  test(`keeps the session as it is when Haiku gives ${reply === "reject" ? "a rejection" : "an API error"}`, async ($, on) => {
    const clock = mock.clock(on, {now: LAST_REPLY_AT + 20 * 60 * MINUTE});
    const {statuses, store, commands} = engine(on, lastReply(80_000), {
      completeReply: reply,
      messages: resumed,
    });
    await resume($, clock);
    expect(statuses.at(-1)).toContain("the session is kept as it is");
    expect(store.size).toBe(0);
    expect(commands.length).toBe(0);
  });
}

test("keeps nothing when Haiku says the work is finished", async ($, on) => {
  const clock = mock.clock(on, {now: LAST_REPLY_AT + 20 * 60 * MINUTE});
  const {statuses, store, commands} = engine(on, lastReply(80_000), {
    completeReply: {text: "NO_HANDOFF"},
    messages: resumed,
  });
  await resume($, clock);
  expect(statuses.at(-1)).toBeUndefined();
  expect(store.size).toBe(0);
  expect(commands.length).toBe(0);
});

test(
  "with coldAction notice the built handoff waits for /handoff now",
  {options: {coldAction: "notice"}},
  async ($, on) => {
    const clock = mock.clock(on, {now: LAST_REPLY_AT + 20 * 60 * MINUTE});
    const {statuses, store, commands} = engine(on, lastReply(80_000), {
      messages: resumed,
    });
    await resume($, clock);
    expect(commands.length).toBe(0);
    expect(store.size).toBe(1);
    expect(statuses.at(-1)).toContain("/handoff now");
  },
);

test(
  "with coldAction off a cold resume builds nothing",
  {options: {coldAction: "off"}},
  async ($, on) => {
    const clock = mock.clock(on, {now: LAST_REPLY_AT + 20 * 60 * MINUTE});
    const {completions} = engine(on, lastReply(80_000), {messages: resumed});
    await resume($, clock);
    expect(completions.length).toBe(0);
  },
);
