import type {
  On,
  SessionCompactResult,
  SessionCompactTrigger,
  SessionMessage,
} from "claude-code";
import {
  expect,
  mock,
  type Plugin,
  type TestBody,
  type TestOptions,
  test,
} from "claude-code/testing";
import {withFiles} from "../hooks/register";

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
  // The session's permission mode.
  mode?: string;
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
  // Haiku answers once this settles.
  completeGate?: Promise<void>;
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
  on("session.end", (_$, e) => ({sessionId: e.sessionId}));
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
  on("session.cwd", () => ({value: "D:/ws/demo/.wt/DEMO-1"}));
  on("session.root", () => ({value: "D:/ws/demo"}));
  on("session.usage", () => ({
    value: {
      context: {tokens: contextTokens, window: 1_000_000},
      rateLimits: [],
      startedAt: 0,
    },
  }));
  on("env.get", (_$, e) => ({value: options.env?.[e.name]}));
  on("state.get", () => ({
    value: {value: options.mode ?? "auto", version: 1},
  }));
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
  on("model.complete", async (_$, e) => {
    completions.push({model: e.model, prompt: e.prompt});
    await options.completeGate;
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
  // The prompt box, as $.prompt.fill leaves it.
  const box = {text: ""};
  on("prompt.read", () => ({value: {cursor: 0, text: box.text}}));
  on("prompt.fill", (_$, e) => {
    box.text = e.text;
    return {isFilled: true};
  });
  return {
    box,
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

// The tests of the [54m] handoff fork, off by default since 0.7.0.
const warm = (extra: TestOptions = {}): TestOptions => ({
  ...extra,
  options: {warmHandoff: "on", ...extra.options},
});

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

test(
  "writes the handoff, then opens a new named conversation once the refreshed cache is cold",
  warm(),
  async ($, on) => {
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
  },
);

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
  warm({plugins: [keepalive]}),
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
  "DEMO-303_20261015_150400",
  "DEMO-303_2026-10-15 13:04",
  "DEMO-303_20261015_150400_20261015_170400",
]) {
  test(
    `replaces the stamp on "${title}" instead of adding another`,
    warm(),
    async ($, on) => {
      const clock = mock.clock(on);
      const {commands} = engine(on, cacheWrite("1h"), {
        title,
        transcriptKeys: ["DEMO-303"],
      });
      await oneTurn($);
      await clock.advance(2 * 60 * MINUTE);
      expect(commands[1]).toMatch(/^rename DEMO-303_\d{8}_\d{6}$/);
    },
  );
}

test(
  "lets Claude Code name an unnamed conversation before the clear",
  warm(),
  async ($, on) => {
    const clock = mock.clock(on);
    const {commands} = engine(on, cacheWrite("1h"), {title: ""});
    await oneTurn($);

    await clock.advance(2 * 60 * MINUTE);
    expect(commands[0]).toBe("rename");
    expect(commands[1]).toBe("clear");
    expect(commands[2]).toMatch(/^rename Picked name_\d{8}_\d{6}$/);
  },
);

test("sits out a conversation under 50k tokens", warm(), async ($, on) => {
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

test(
  "names a turn that never completed when a later turn starts after the TTL",
  warm(),
  async ($, on) => {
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
  },
);

test(
  "logs no idle gap when the person is back before the TTL",
  warm(),
  async ($, on) => {
    const clock = mock.clock(on);
    const {logs} = engine(on, cacheWrite("1h"), {contextTokens: 20_000});
    await oneTurn($);

    await clock.advance(30 * MINUTE);
    await $.turn.start({text: "again", turnId: "t2"});
    expect(logs).toEqual([]);
  },
);

test(
  "keeps nothing and does nothing at cold when the work is finished",
  warm(),
  async ($, on) => {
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
  },
);

test(
  "pins the notice when the new conversation is refused",
  warm(),
  async ($, on) => {
    const clock = mock.clock(on);
    const {statuses} = engine(on, cacheWrite("1h"), {isCommandRefused: true});
    await oneTurn($);

    await clock.advance(2 * 60 * MINUTE);
    expect(statuses.length).toBe(1);
    expect(statuses[0]).toContain("/handoff now");
  },
);

test(
  "a refused rename leaves the new conversation unnamed and still carries the handoff",
  warm(),
  async ($, on) => {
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
  },
);

test(
  "does nothing at all on the 5 minute cache tier",
  warm(),
  async ($, on) => {
    const clock = mock.clock(on);
    const {store, statuses, commands, forks} = engine(on, cacheWrite("5m"));
    await oneTurn($);

    await clock.advance(2 * 60 * MINUTE);
    expect(forks.length).toBe(0);
    expect(store.size).toBe(0);
    expect(commands.length).toBe(0);
    expect(statuses.length).toBe(0);
  },
);

test(
  "reads the cache tier from the transcript under CLAUDE_CONFIG_DIR",
  warm(),
  async ($, on) => {
    const clock = mock.clock(on);
    const {forks} = engine(on, cacheWrite("5m"), {
      env: {CLAUDE_CONFIG_DIR: "C:/cfg", USERPROFILE: "C:/Users/me"},
      transcriptAt: "C:/cfg/projects/D--ws-demo/session-1.jsonl",
    });
    await oneTurn($);

    await clock.advance(2 * 60 * MINUTE);
    expect(forks.length).toBe(0);
  },
);

test(
  "a subagent's newer 1h write does not hide the main thread's 5m tier",
  warm(),
  async ($, on) => {
    const clock = mock.clock(on);
    const sidechain = cacheWrite("1h").replace("{", '{"isSidechain":true,');
    const {forks, statuses} = engine(on, `${cacheWrite("5m")}\n${sidechain}`);
    await oneTurn($);

    await clock.advance(2 * 60 * MINUTE);
    expect(forks.length).toBe(0);
    expect(statuses.length).toBe(0);
  },
);

test(
  "a 5 minute tier seen only at the handoff mark ends the gap quietly",
  warm(),
  async ($, on) => {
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
  },
);

test(
  "a machine that slept past cold writes no handoff and shows the notice",
  warm(),
  async ($, on) => {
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
  },
);

test(
  "a prompt typed while the handoff forks keeps no handoff and clears nothing",
  warm(),
  async ($, on) => {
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
  },
);

test(
  "a prompt in the old conversation drops its stored handoff",
  warm(),
  async ($, on) => {
    const clock = mock.clock(on);
    const {store} = engine(on, cacheWrite("1h"));
    await oneTurn($);

    await clock.advance(60 * MINUTE);
    expect(store.size).toBe(1);

    await $.turn.start({text: "back before cold", turnId: "t2"});
    expect(store.size).toBe(0);
  },
);

test(
  "only pins the notice with coldAction notice",
  warm({options: {coldAction: "notice"}}),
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
  warm({options: {coldAction: "off"}}),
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

test("/handoff off sits out the next gap", warm(), async ($, on) => {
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

test(
  "a resumed session with a stored handoff offers it, and /handoff now opens it",
  warm(),
  async ($, on) => {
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

    await $.prompt.submit({
      origin: {kind: "composer"},
      text: "go",
      wait: false,
    });
    expect(prompts[0]).toContain("stored body");
    expect(store.size).toBe(0);
  },
);

test(
  "the cold handoff names the new conversation after the ticket too",
  warm(),
  async ($, on) => {
    const clock = mock.clock(on);
    const {commands} = engine(on, cacheWrite("1h"), {
      title: "block-company-login-decision_20261015_150400",
      transcriptKeys: ["DEMO-202", "DEMO-202", "DEMO-202"],
    });
    await oneTurn($);
    await clock.advance(2 * 60 * MINUTE);
    expect(commands[0]).toBe("clear");
    expect(commands[1]).toMatch(/^rename DEMO-202_\d{8}_\d{6}$/);
  },
);

// The naming rules /rename-jira-stamp shares: a name typed with /rename, else
// the key named most, the first on a tie, with standards, test case ids,
// injected instructions and the git branch skipped.
const ticketCases: [string, EngineOptions, RegExp][] = [
  [
    "the key mentioned most",
    {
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
    },
    /^rename DEMO-202_\d{8}_\d{6}$/,
  ],
  [
    "the old name over a key only the instructions name",
    {instructionKeys: ["DEMO-505", "DEMO-505"], transcriptKeys: []},
    /^rename My work_\d{8}_\d{6}$/,
  ],
  [
    "the conversation's key over the git branch's",
    {
      gitBranch: "fix/DEMO-606",
      title: "",
      transcriptKeys: ["DEMO-707", "DEMO-707", "DEMO-707"],
    },
    /^rename DEMO-707_\d{8}_\d{6}$/,
  ],
  [
    "the ticket over a test case id like P1-AP-03",
    {
      title: "",
      transcriptKeys: [
        "P1-AP-03",
        "P1-AP-03",
        "DEMO-202",
        "DEMO-202",
        "DEMO-202",
      ],
    },
    /^rename DEMO-202_\d{8}_\d{6}$/,
  ],
  [
    "the subtask the handoff note names over the parent named more",
    {
      forkText: "**Ticket:** DEMO-8421\n\nhandoff body",
      title: "",
      transcriptKeys: ["DEMO-8111", "DEMO-8111", "DEMO-8111", "DEMO-8421"],
    },
    /^rename DEMO-8421_\d{8}_\d{6}$/,
  ],
  [
    "the key named most when the note's key is not in the conversation",
    {
      forkText: "Ticket: DEMO-999\n\nhandoff body",
      title: "",
      transcriptKeys: ["DEMO-202", "DEMO-202", "DEMO-202"],
    },
    /^rename DEMO-202_\d{8}_\d{6}$/,
  ],
  [
    "the old name when the note says no ticket",
    {
      forkText: "Ticket: none\n\nhandoff body",
      title: "aws-saa-practice_20261129_105200",
      transcriptKeys: ["DEMO-202", "DEMO-202", "DEMO-202"],
    },
    /^rename aws-saa-practice_\d{8}_\d{6}$/,
  ],
  [
    "the name typed with /rename over the ticket",
    {title: "DEMO-101", transcriptKeys: ["DEMO-202", "DEMO-202"]},
    /^rename DEMO-101_\d{8}_\d{6}$/,
  ],
];
for (const [name, options, expected] of ticketCases) {
  test(
    `the cold handoff names the new conversation after ${name}`,
    warm(),
    async ($, on) => {
      const clock = mock.clock(on);
      const {commands} = engine(on, cacheWrite("1h"), options);
      await oneTurn($);
      await clock.advance(2 * 60 * MINUTE);
      expect(commands[1]).toMatch(expected);
    },
  );
}

test(
  "a new conversation restarted before its first prompt shows the handoff and still carries it",
  warm(),
  async ($, on) => {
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

    await $.prompt.submit({
      origin: {kind: "composer"},
      text: "go",
      wait: false,
    });
    expect(commands.length).toBe(0);
    expect(prompts[0]).toContain("carried body");
    expect(prompts[0]).toContain("claude --resume session-0");
    expect(prompts[0]).not.toContain("--dangerously-skip-permissions");
    expect(prompts[0]).toEndWith("go");
    expect(store.size).toBe(0);
  },
);

test("the command to reopen the old conversation keeps bypassing permissions", async ($, on) => {
  mock.clock(on, {now: 10 * MINUTE});
  const {notices, prompts} = engine(on, cacheWrite("1h"), {
    mode: "bypassPermissions",
    stored: {
      "handoff:session-1": {
        cwd: "D:/ws/demo",
        fromSessionId: "session-0",
        text: "carried body",
        writtenAt: 5 * MINUTE,
      },
    },
  });
  await $.session.start({
    cwd: "D:/ws/demo",
    isInteractive: true,
    surface: null,
  });
  await $.prompt.submit({origin: {kind: "composer"}, text: "go", wait: false});
  const reopen = "claude --resume session-0 --dangerously-skip-permissions";
  expect(notices[0]).toContain(reopen);
  expect(prompts[0]).toContain(reopen);
});

test(
  "a taken /handoff falls back to /cache-handoff and session.start runs on",
  warm(),
  async ($, on) => {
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
  },
);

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

const ANSWER = "Pick one:\n\n1. Keep the hook.\n2. Drop it.";
const answered: SessionMessage[] = [
  ...resumed,
  {role: "assistant", text: ANSWER, toolUses: []},
  {
    role: "assistant",
    text: "",
    toolUses: [{input: {}, text: "", tool: "Read", tool_use_id: "u2"}],
  },
];

test("the prompt after a Haiku handoff carries Claude's last answer word for word", async ($, on) => {
  const clock = mock.clock(on, {now: LAST_REPLY_AT + 20 * 60 * MINUTE});
  const {prompts} = engine(on, lastReply(80_000), {messages: answered});
  await resume($, clock);
  await $.prompt.submit({
    origin: {kind: "composer"},
    text: "ok to 2",
    wait: false,
  });
  expect(prompts[0]).toContain("rebuilt body");
  expect(prompts[0]).toContain(ANSWER);
  expect(prompts[0]).toEndWith("ok to 2");
});

test(
  "a handoff forked over the warm cache keeps Claude's last answer word for word",
  warm(),
  async ($, on) => {
    const clock = mock.clock(on);
    const {store} = engine(on, cacheWrite("1h"), {messages: answered});
    await oneTurn($);
    await clock.advance(55 * MINUTE);
    expect(store.get("handoff:session-1")).toMatchObject({
      text: expect.stringContaining(ANSWER),
    });
  },
);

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

for (const text of ["NO_HANDOFF", "**Ticket:** none\n\nNO_HANDOFF"]) {
  test(`keeps nothing when Haiku says the work is finished: ${JSON.stringify(text)}`, async ($, on) => {
    const clock = mock.clock(on, {now: LAST_REPLY_AT + 20 * 60 * MINUTE});
    const {statuses, store, commands} = engine(on, lastReply(80_000), {
      completeReply: {text},
      messages: resumed,
    });
    await resume($, clock);
    expect(statuses.at(-1)).toBeUndefined();
    expect(store.size).toBe(0);
    expect(commands.length).toBe(0);
  });
}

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

const typedPrompt = (text: string) => ({
  origin: {kind: "composer" as const},
  text,
  wait: false,
});

// The person pressing Enter: Claude Code empties the box and puts a prompt a
// hook drops back in it.
const typeInBox = async (
  $: Parameters<TestBody>[0],
  box: {text: string},
  text: string,
) => {
  box.text = "";
  const result = await $.prompt.submit(typedPrompt(text));
  if (result.drop !== undefined) box.text = text;
};

test("forks no handoff at 54 minutes by default and does nothing at cold", async ($, on) => {
  const clock = mock.clock(on);
  const {forks, commands, statuses} = engine(on, cacheWrite("1h"));
  await oneTurn($);
  await clock.advance(3 * 60 * MINUTE);
  expect(forks.length).toBe(0);
  expect(commands.length).toBe(0);
  expect(statuses.length).toBe(0);
});

test("the first prompt after a cold gap is held while Haiku writes the handoff, then sent in the new conversation", async ($, on) => {
  const clock = mock.clock(on);
  const {box, completions, commands, prompts, statuses} = engine(
    on,
    cacheWrite("1h"),
    {messages: resumed},
  );
  await oneTurn($);
  await clock.advance(61 * MINUTE);

  await typeInBox($, box, "go on");
  expect(prompts.length).toBe(0);
  await clock.advance(1);
  expect(completions.length).toBe(1);
  expect(statuses[0]).toContain("building a handoff from the transcript");
  expect(commands[0]).toBe("clear");
  expect(box.text).toBe("");
  expect(prompts.length).toBe(1);
  expect(prompts[0]).toContain("rebuilt body");
  expect(prompts[0]).toEndWith("go on");
});

test(
  "with coldAction notice a held prompt goes back to the box",
  {options: {coldAction: "notice"}},
  async ($, on) => {
    const clock = mock.clock(on);
    const {box, commands, prompts} = engine(on, cacheWrite("1h"), {
      messages: resumed,
    });
    await oneTurn($);
    await clock.advance(61 * MINUTE);
    await typeInBox($, box, "go on");
    await clock.advance(1);
    expect(commands.length).toBe(0);
    expect(prompts.length).toBe(0);
    expect(box.text).toBe("go on");
  },
);

test("Enter pressed again on the prompt put back while Haiku writes sends it once", async ($, on) => {
  const clock = mock.clock(on);
  let answer = (): void => undefined;
  const completeGate = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const {box, prompts} = engine(on, cacheWrite("1h"), {
    completeGate,
    messages: resumed,
  });
  await oneTurn($);
  await clock.advance(61 * MINUTE);
  await typeInBox($, box, "go on");
  await clock.advance(1);
  await typeInBox($, box, "go on");
  await typeInBox($, box, "go on, and test it");

  answer();
  await clock.advance(1);
  expect(prompts.length).toBe(1);
  expect(prompts[0]).toEndWith("go on, and test it");
  expect(box.text).toBe("");
});

test("a held prompt leaves the box while Haiku writes, and text typed since stays", async ($, on) => {
  const clock = mock.clock(on);
  let answer = (): void => undefined;
  const completeGate = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const {box, prompts} = engine(on, cacheWrite("1h"), {
    completeGate,
    messages: resumed,
  });
  await oneTurn($);
  await clock.advance(61 * MINUTE);
  await typeInBox($, box, "go on");
  box.text += "\nand the PR";
  await clock.advance(1);
  expect(box.text).toBe("and the PR");
  expect(prompts.length).toBe(0);

  answer();
  await clock.advance(1);
  expect(prompts.length).toBe(1);
  expect(prompts[0]).toEndWith("go on");
  expect(box.text).toBe("and the PR");
});

test("a held prompt with a leading space leaves the box", async ($, on) => {
  const clock = mock.clock(on);
  const {box, prompts} = engine(on, cacheWrite("1h"), {messages: resumed});
  await oneTurn($);
  await clock.advance(61 * MINUTE);
  await typeInBox($, box, " go on");
  await clock.advance(1);
  expect(prompts.length).toBe(1);
  expect(box.text).toBe("");
});

// Prompts queued during /compact are dropped back to back, each put back a line below.
test("prompts held together all leave the box once sent again, and text typed since stays", async ($, on) => {
  const clock = mock.clock(on);
  const {box, prompts} = engine(on, cacheWrite("1h"), {messages: resumed});
  await oneTurn($);
  await clock.advance(61 * MINUTE);
  for (const text of ["log work", "move to review", "comment on both"]) {
    const result = await $.prompt.submit(typedPrompt(text));
    if (result.drop !== undefined)
      box.text = box.text === "" ? text : `${box.text}\n${text}`;
  }
  box.text += "\nand the PR";

  await clock.advance(1);
  expect(prompts.length).toBe(3);
  expect(box.text).toBe("and the PR");
});

test("a held prompt whose image cannot be saved goes back to the box, refused until the image is pasted again, then carries the handoff", async ($, on) => {
  const clock = mock.clock(on);
  const {box, commands, prompts} = engine(on, cacheWrite("1h"), {
    messages: resumed,
  });
  await oneTurn($);
  await clock.advance(61 * MINUTE);
  const held = await $.prompt.submit({
    ...typedPrompt("[Image #3]"),
    attachments: [{type: "image"}],
  });
  expect(held.drop).toContain("add them again");
  box.text = "[Image #3]";
  await clock.advance(1);
  expect(commands[0]).toBe("clear");
  expect(prompts.length).toBe(0);
  expect(box.text).toBe("[Image #3]");

  const lost = await $.prompt.submit(typedPrompt("[Image #3]"));
  expect(lost.drop).toContain("paste the image again");
  expect(prompts.length).toBe(0);

  await $.prompt.submit({
    ...typedPrompt("[Image #4]"),
    attachments: [{type: "image"}],
  });
  expect(prompts.length).toBe(1);
  expect(prompts[0]).toContain("rebuilt body");
  expect(prompts[0]).toEndWith("[Image #4]");
});

const savedFiles: [string, string, string[], string][] = [
  [
    "names each saved file where its tag stood",
    "compare [Image #3] with [Image #4]",
    ["a.png", "b.png"],
    "compare [Attached file, read it: a.png] with [Attached file, read it: b.png]",
  ],
  [
    "adds a file with no tag below the text",
    "read this",
    ["a.pdf"],
    "read this\n[Attached file, read it: a.pdf]",
  ],
];
for (const [name, text, files, resent] of savedFiles) {
  test(`the resend of a held prompt ${name}`, () => {
    expect(withFiles(text, files)).toBe(resent);
  });
}

const passingGaps: [string, number, number][] = [
  ["a warm gap", 30 * MINUTE, 120_000],
  ["a cold gap under 50k", 2 * 60 * MINUTE, 20_000],
];
for (const [name, gap, contextTokens] of passingGaps) {
  test(`the first prompt after ${name} passes with no Haiku call`, async ($, on) => {
    const clock = mock.clock(on);
    const {completions, prompts} = engine(on, cacheWrite("1h"), {
      contextTokens,
      messages: resumed,
    });
    await oneTurn($);
    await clock.advance(gap);
    await $.prompt.submit(typedPrompt("go on"));
    expect(prompts).toEqual(["go on"]);
    expect(completions.length).toBe(0);
  });
}

test(
  "a cache-keepalive refresh moves the cold time, so a prompt before it passes",
  {plugins: [keepalive]},
  async ($, on) => {
    const clock = mock.clock(on);
    const {completions, prompts} = engine(on, cacheWrite("1h"), {
      forkCacheRead: 90_000,
      messages: resumed,
    });
    await oneTurn($);
    await clock.advance(61 * MINUTE);
    await $.prompt.submit(typedPrompt("go on"));
    expect(prompts).toEqual(["go on"]);
    expect(completions.length).toBe(0);
  },
);

for (const reply of ["api-error", {text: "NO_HANDOFF"}] as const) {
  test(`a held prompt is sent to the old conversation when Haiku gives ${reply === "api-error" ? "an API error" : "NO_HANDOFF"}`, async ($, on) => {
    const clock = mock.clock(on);
    const {box, completions, commands, prompts} = engine(on, cacheWrite("1h"), {
      completeReply: reply,
      messages: resumed,
    });
    await oneTurn($);
    await clock.advance(61 * MINUTE);
    await typeInBox($, box, "go on");
    await clock.advance(1);
    expect(commands.length).toBe(0);
    expect(prompts).toEqual(["go on"]);
    expect(box.text).toBe("");
    expect(completions.length).toBe(1);
  });
}

test("prompts sent while a resume's handoff is written are held, slash commands pass", async ($, on) => {
  const clock = mock.clock(on, {now: LAST_REPLY_AT + 20 * 60 * MINUTE});
  let answer = (): void => undefined;
  const completeGate = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const {box, commands, prompts} = engine(on, lastReply(80_000), {
    completeGate,
    messages: resumed,
  });
  await resume($, clock);
  expect(commands.length).toBe(0);

  await typeInBox($, box, "first");
  await $.prompt.submit({
    origin: {asUser: true, kind: "plugin", name: "orregram"},
    text: "from the phone",
    wait: false,
  });
  await $.prompt.submit({
    ...typedPrompt("/status"),
    command: {args: "", name: "status"},
  });
  expect(prompts).toEqual(["/status"]);

  answer();
  await clock.advance(1);
  expect(commands[0]).toBe("clear");
  expect(box.text).toBe("");
  // Sent again in the order held, the first carrying the handoff.
  expect(prompts[1]).toContain("rebuilt body");
  expect(prompts[1]).toEndWith("first");
  expect(prompts[2]).toBe("from the phone");
});

// The person typing /clear: the command runs, then the session it ends ends.
const typeClear = async ($: Parameters<TestBody>[0], sessionId: string) => {
  await $.command.run({...typed, args: "", command: "clear"});
  await $.session.end({reason: "clear", resume: {id: sessionId}, sessionId});
};

test("a /clear typed after a cold gap opens an unrelated conversation with no handoff", async ($, on) => {
  const clock = mock.clock(on);
  const {completions, commands, logs, prompts} = engine(on, cacheWrite("1h"), {
    messages: resumed,
  });
  await oneTurn($);
  await clock.advance(61 * MINUTE);
  await typeClear($, "session-1");
  await $.prompt.submit(typedPrompt("other work"));
  expect(prompts).toEqual(["other work"]);
  await clock.advance(1);
  expect(completions.length).toBe(0);
  expect(commands).toEqual(["clear"]);
  expect(logs).toEqual([]);
});

test(
  "a /clear typed after the switch drops the handoff, and the mod's own clear ending late keeps it",
  warm(),
  async ($, on) => {
    const clock = mock.clock(on);
    const {commands, prompts} = engine(on, cacheWrite("1h"));
    await oneTurn($);
    await clock.advance(115 * MINUTE);
    expect(commands[0]).toBe("clear");

    await $.session.end({
      reason: "clear",
      resume: {id: "session-1"},
      sessionId: "session-1",
    });
    const shown = await $.command.run({...typed, args: "", command: "handoff"});
    expect(shown.text).toContain("handoff body");

    await typeClear($, "session-2");
    await $.prompt.submit(typedPrompt("other work"));
    expect(prompts).toEqual(["other work"]);
  },
);

const compactions: [
  string,
  SessionCompactTrigger,
  SessionCompactResult,
  number,
][] = [
  [
    "a compaction a plugin runs after a cold gap ends it, so the next prompt stays",
    "plugin",
    {messages: resumed},
    0,
  ],
  [
    "a vetoed compaction keeps the cold gap, so the next prompt still hands off",
    "plugin",
    {skip: "vetoed"},
    1,
  ],
  [
    "a precompute keeps the cold gap, so the next prompt still hands off",
    "precompute",
    {messages: resumed},
    1,
  ],
];
for (const [name, trigger, compacted, handoffs] of compactions) {
  test(name, async ($, on) => {
    const clock = mock.clock(on);
    const {completions, prompts} = engine(on, cacheWrite("1h"), {
      messages: resumed,
    });
    on("session.compact", () => compacted);
    await oneTurn($);
    await clock.advance(61 * MINUTE);
    await $.session.compact({messages: resumed, trigger});
    await $.prompt.submit(typedPrompt("other work"));
    await clock.advance(1);
    expect(completions.length).toBe(handoffs);
    if (handoffs === 0) expect(prompts).toEqual(["other work"]);
  });
}

// The person typing /compact, as the mod hears it where an organization's
// managed settings keep session.compact from installed plugins.
const typeCompact = ($: Parameters<TestBody>[0]) =>
  $.command.run({...typed, args: "", command: "compact"});
const compactRuns = (commands: string[]) =>
  commands.filter((command) => command === "compact").length;

test("a /compact typed after a cold gap is skipped, and Haiku writes the handoff instead", async ($, on) => {
  const clock = mock.clock(on);
  const {commands, completions, prompts} = engine(on, cacheWrite("1h"), {
    messages: resumed,
  });
  await oneTurn($);
  await clock.advance(61 * MINUTE);
  const result = await typeCompact($);
  expect(result.text).toContain("The cache is cold");
  await clock.advance(1);
  expect(compactRuns(commands)).toBe(0);
  expect(completions.length).toBe(1);
  expect(commands[0]).toBe("clear");

  await $.prompt.submit(typedPrompt("go on"));
  expect(prompts[0]).toContain("rebuilt body");
  expect(prompts[0]).toEndWith("go on");
});

test("a /compact typed on a warm cache runs and ends the gap, so a later prompt stays", async ($, on) => {
  const clock = mock.clock(on);
  const {commands, completions, prompts} = engine(on, cacheWrite("1h"), {
    messages: resumed,
  });
  await oneTurn($);
  await clock.advance(30 * MINUTE);
  await typeCompact($);
  expect(compactRuns(commands)).toBe(1);
  await clock.advance(31 * MINUTE);
  await $.prompt.submit(typedPrompt("other work"));
  await clock.advance(1);
  expect(completions.length).toBe(0);
  expect(prompts).toEqual(["other work"]);
});

test("a /compact typed again after Haiku fails on a cold gap runs", async ($, on) => {
  const clock = mock.clock(on);
  const {commands, completions} = engine(on, cacheWrite("1h"), {
    completeReply: "api-error",
    messages: resumed,
  });
  await oneTurn($);
  await clock.advance(61 * MINUTE);
  await typeCompact($);
  await clock.advance(1);
  expect(completions.length).toBe(1);
  expect(compactRuns(commands)).toBe(0);

  await typeCompact($);
  expect(compactRuns(commands)).toBe(1);
});

test("a /compact typed while Haiku writes is skipped, and Haiku runs once", async ($, on) => {
  const clock = mock.clock(on);
  let answer = (): void => undefined;
  const completeGate = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const {commands, completions} = engine(on, cacheWrite("1h"), {
    completeGate,
    messages: resumed,
  });
  await oneTurn($);
  await clock.advance(61 * MINUTE);
  await $.prompt.submit(typedPrompt("go on"));
  await clock.advance(1);
  const result = await typeCompact($);
  expect(result.text).toContain("The cache is cold");
  answer();
  await clock.advance(1);
  expect(compactRuns(commands)).toBe(0);
  expect(completions.length).toBe(1);
});
