import type {ModelForkResult, On} from "claude-code";
import {expect, type TestBody, test} from "claude-code/testing";

const usage = {
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 100_000,
  input_tokens: 0,
  output_tokens: 0,
};

const answered = (text: string) =>
  ({isAnswered: true, text, usage}) as ModelForkResult;

const goal = (scope: string, condition: string, outside: string[] = []) => ({
  condition,
  outside,
  scope,
});

const THREE = answered(
  `Here they are:\n${JSON.stringify([
    goal("Next step", "the parser test passes"),
    goal("Whole task", "pnpm test exits 0,\n  output shown", ["push"]),
    goal("Whole ticket", "every item is done"),
  ])}`,
);

// The engine beneath the mod: the fork gives `reply`, and the dialog gives
// `answer`, or is dismissed when there is none.
const engine = (
  on: On,
  reply: ModelForkResult,
  answer?: string,
  draft = "",
) => {
  const seen = {
    box: draft,
    forks: [] as string[],
    logs: [] as string[],
    options: [] as string[],
    ran: [] as string[],
  };
  on("session.start", (_$, e) => ({cwd: e.cwd}));
  on("command.register", (_$, e) => ({value: {command: e.name}}));
  on("command.run", {command: "goal"}, (_$, e) => {
    seen.ran.push(e.args);
    return {text: ""};
  });
  on("prompt.submit", (_$, e, next) => {
    seen.ran.push(e.text);
    return next(e);
  });
  on("model.fork", (_$, e) => {
    seen.forks.push(e.prompt);
    return {value: reply};
  });
  on("ui.status", () => ({value: undefined}));
  on("ui.log", (_$, e) => {
    seen.logs.push(e.text);
    return {value: undefined};
  });
  on("tool.call", {tool: "AskUserQuestion"}, (_$, e) => {
    const asked = e.questions[0];
    seen.options = asked?.options.map((option) => option.label) ?? [];
    if (answer === undefined) return {deny: "dismissed"};
    const answers = {[asked?.question ?? ""]: answer};
    return {result: {answers, questions: e.questions}} as never;
  });
  on("prompt.read", () => ({value: {cursor: 0, text: seen.box}}));
  on("prompt.fill", (_$, e) => {
    seen.box = e.text;
    return {isFilled: true};
  });
  return seen;
};

const goalIdeas = async ($: Parameters<TestBody>[0]) => {
  await $.session.start({
    cwd: "D:/ws/demo",
    isInteractive: true,
    surface: null,
  });
  const ran = await $.command.run({
    args: "",
    command: "goal-ideas",
    origin: {kind: "composer"},
    presentation: {columns: 120, isFullscreen: false},
  });
  return ran.text;
};

test("the picked goal goes in the prompt box on one line and is not run", async ($, on) => {
  const seen = engine(on, THREE, "2. Whole task");
  expect(await goalIdeas($)).toContain("press Enter");
  expect(seen.forks.length).toBe(1);
  expect(seen.options).toEqual([
    "1. Next step",
    "2. Whole task",
    "3. Whole ticket",
  ]);
  expect(seen.box).toBe("/goal pnpm test exits 0, output shown");
  expect(seen.ran).toEqual([]);
});

test("each goal and each thing it leaves out is logged on its own line", async ($, on) => {
  const seen = engine(on, THREE, "1. Next step");
  await goalIdeas($);
  expect(seen.logs).toEqual([
    "1. Next step: the parser test passes",
    "2. Whole task: pnpm test exits 0, output shown",
    "   Outside the goal: push",
    "3. Whole ticket: every item is done",
  ]);
});

test("text typed under Other becomes the goal", async ($, on) => {
  const seen = engine(on, THREE, "lint is clean");
  await goalIdeas($);
  expect(seen.box).toBe("/goal lint is clean");
});

test("a dismissed dialog leaves the prompt box alone", async ($, on) => {
  const seen = engine(on, THREE);
  expect(await goalIdeas($)).toBe("No goal picked.");
  expect(seen.box).toBe("");
});

test("a single goal goes in the box without a dialog", async ($, on) => {
  const only = answered(JSON.stringify([goal("Task", "/goal lint exits 0")]));
  const seen = engine(on, only);
  await goalIdeas($);
  expect(seen.options).toEqual([]);
  expect(seen.box).toBe("/goal lint exits 0");
});

test("at most three goals are offered", async ($, on) => {
  const four = ["a", "b", "c", "d"].map((name) => goal(name, name));
  const seen = engine(on, answered(JSON.stringify(four)), "1. a");
  await goalIdeas($);
  expect(seen.options).toEqual(["1. a", "2. b", "3. c"]);
});

test("a draft typed meanwhile is kept and the goal is printed", async ($, on) => {
  const seen = engine(on, THREE, "1. Next step", "my draft");
  expect(await goalIdeas($)).toContain("/goal the parser test passes");
  expect(seen.box).toBe("my draft");
});

test("an empty session stops with one line", async ($, on) => {
  const seen = engine(on, {isAnswered: false, reason: "nothing-to-fork"});
  const text = await goalIdeas($);
  expect(text).toContain("No finished turn");
  expect(text).not.toContain("\n");
  expect(seen.logs).toEqual([]);
  expect(seen.box).toBe("");
});

test("a failed fork names the reason and fills nothing", async ($, on) => {
  const seen = engine(on, {
    isAnswered: false,
    reason: "empty-reply",
    usage,
  } as ModelForkResult);
  expect(await goalIdeas($)).toContain("empty-reply");
  expect(seen.box).toBe("");
});

test("a reply that is no goal list fills nothing", async ($, on) => {
  const seen = engine(on, answered("Sorry, I cannot help."));
  expect(await goalIdeas($)).toContain("could not be read");
  expect(seen.box).toBe("");
});

test("a reply with no goals says there is no work in progress", async ($, on) => {
  engine(on, answered("[]"));
  expect(await goalIdeas($)).toContain("No work in progress");
});
