import type {On} from "claude-code";
import {expect, type TestBody, test} from "claude-code/testing";

const engine = (
  on: On,
  env: Record<string, string>,
  created: {exitCode: number; stdout: string},
) => {
  const ran: string[][] = [];
  on("session.start", (_$, e) => ({cwd: e.cwd}));
  on("command.register", () => ({value: {command: "orca-reload"}}));
  on("session.id", () => ({value: "session-1"}));
  on("env.get", (_$, e) => ({value: env[e.name]}));
  on("process.run", (_$, e) => {
    ran.push([...e.argv]);
    return {
      value:
        e.argv[2] === "create"
          ? {...created, stderr: ""}
          : {exitCode: 0, stderr: "", stdout: '{"ok":true}'},
    } as never;
  });
  return ran;
};

const ORCA = {ORCA_TERMINAL_HANDLE: "term_1", ORCA_WORKTREE_ID: "wt-1"};

const reload = async ($: Parameters<TestBody>[0]) => {
  await $.session.start({
    cwd: "D:/ws/demo",
    isInteractive: true,
    surface: null,
  });
  return $.command.run({
    args: "",
    command: "orca-reload",
    origin: {kind: "composer"},
    presentation: {columns: 120, isFullscreen: false},
  });
};

test("/orca-reload opens a resumed tab, then closes this one", async ($, on) => {
  const ran = engine(on, ORCA, {exitCode: 0, stdout: '{"ok":true}'});
  expect((await reload($)).text).toBe("Resumed in a new tab.");
  expect(ran).toEqual([
    [
      "orca",
      "terminal",
      "create",
      "--worktree",
      "id:wt-1",
      "--focus",
      "--json",
      "--command",
      "claude --resume session-1",
    ],
    ["orca", "terminal", "close", "--terminal", "term_1", "--tab", "--json"],
  ]);
});

test("/orca-reload keeps this tab when the new one fails to open", async ($, on) => {
  const ran = engine(on, ORCA, {exitCode: 1, stdout: "runtime not reachable"});
  expect((await reload($)).text).toContain(
    "this tab stays open: runtime not reachable",
  );
  expect(ran.length).toBe(1);
});

test("/orca-reload does nothing outside an Orca terminal", async ($, on) => {
  const ran = engine(on, {}, {exitCode: 0, stdout: '{"ok":true}'});
  expect((await reload($)).text).toBe("Not an Orca terminal, nothing done.");
  expect(ran).toEqual([]);
});
