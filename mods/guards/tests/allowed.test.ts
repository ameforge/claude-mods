import {expect, test} from "claude-code/testing";
import {allowRules, isAllowed} from "../hooks/allowed";

const ROOT = "D:/ws/app";
const LOCAL = JSON.stringify({
  permissions: {allow: ["Bash(git add:*)", "Bash(git commit:*)", "Read"]},
});

test("allowed matches every part of a command against the allow rules", () => {
  const rules = allowRules([LOCAL, "not json", "{}"], "Bash");
  expect(isAllowed("git add -A", rules)).toBe(true);
  expect(isAllowed('git add -A && git commit -m "a; b && c"', rules)).toBe(
    true,
  );
  expect(isAllowed("git add -A && git push", rules)).toBe(false);
  expect(isAllowed("git addx", rules)).toBe(false);
  expect(isAllowed("git add -A", allowRules([LOCAL], "PowerShell"))).toBe(
    false,
  );
  const glob = allowRules(
    [JSON.stringify({permissions: {allow: ["Bash(git * --dry-run)"]}})],
    "Bash",
  );
  expect(isAllowed("git clean -fd --dry-run", glob)).toBe(true);
  expect(isAllowed("git clean -fd", glob)).toBe(false);
  const all = allowRules(
    [JSON.stringify({permissions: {allow: ["Bash"]}})],
    "Bash",
  );
  expect(isAllowed("git reset --hard", all)).toBe(true);
});

// old.ts was dirty at start, so git add -A would sweep it in: stage-guard asks,
// unless the repo's settings allow git add.
test("stage-guard skips its ask when the repo allows the command", async ($, on) => {
  const asked: string[] = [];
  let settings = "{}";
  on("tool.call", (_$, e) => {
    if (e.tool === "AskUserQuestion") asked.push("ask");
    return {result: "ok"} as never;
  });
  on("session.start", (_$, e) => ({cwd: e.cwd}) as never);
  on("session.cwd", () => ({value: ROOT}) as never);
  on("fs.read", (_$, e) => {
    if (!e.path.endsWith("settings.local.json")) throw new Error(e.path);
    return {value: settings} as never;
  });
  on("process.run", (_$, e) => {
    const top = e.argv.includes("rev-parse");
    const stdout = top ? `${ROOT}\n` : " M old.ts\0";
    return {value: {exitCode: 0, stderr: "", stdout}} as never;
  });
  await $.session.start({cwd: ROOT, isInteractive: true, surface: null});
  await $.tool.call({command: "git add -A", tool: "Bash"});
  expect(asked.length).toBe(1);
  settings = LOCAL;
  const swept = await $.tool.call({command: "git add -A", tool: "Bash"});
  expect(swept.deny).toBeUndefined();
  expect(asked.length).toBe(1);
});

// 2026-12-22: a commit sent with cd or git -C from one vibe repo to another
// asked every time, and one of those dialogs held a session for an hour.
test("git-ask is quiet when the repo a commit runs in allows it", async ($, on) => {
  const OTHER = "D:/ws/other";
  const WORK = "D:/ws/work";
  const asked: string[] = [];
  on("tool.call", (_$, e) => {
    if (e.tool !== "AskUserQuestion") return {result: "ok"} as never;
    asked.push("ask");
    const question = e.questions[0]?.question ?? "";
    return {
      result: {answers: {[question]: "Run"}, questions: e.questions},
    } as never;
  });
  on("session.cwd", () => ({value: ROOT}) as never);
  on("fs.read", (_$, e) => {
    const path = e.path.replace(/\\/g, "/");
    const vibe = [ROOT, OTHER].some(
      (root) => path === `${root}/.claude/settings.local.json`,
    );
    // The work repo's checked-in settings allow the commit, which does not count.
    const shared = path === `${WORK}/.claude/settings.json`;
    return {value: vibe || shared ? LOCAL : "{}"} as never;
  });
  on("process.run", (_$, e) => {
    const top = e.argv.includes("rev-parse");
    const dir = [OTHER, WORK].find((d) => e.argv[2]?.startsWith(d)) ?? ROOT;
    const stdout = top ? `${dir}\n` : "";
    const exitCode = e.argv.includes("get-url") ? 2 : 0;
    return {value: {exitCode, stderr: "", stdout}} as never;
  });
  const asks = async (command: string) => {
    asked.length = 0;
    await $.tool.call({command, tool: "Bash"});
    return asked.length > 0;
  };
  for (const command of [
    'git status && git checkout -b x && git commit -m "a; git stash"',
    `cd ${ROOT} && git add a.ts && git commit -m x | tail -1`,
    `git -C '${OTHER}' commit -m x`,
    `cd ${OTHER}/sub && git commit -m x && git log -1`,
    `git commit -m "$(cat <<'EOF'\nfix: a\n\nbody\nEOF\n)"`,
  ]) {
    expect([command, await asks(command)]).toEqual([command, false]);
  }
  for (const command of [
    "git commit -m x && git push",
    `git -C ${WORK} commit -m x`,
    `git commit -m x && cd ${WORK} && git commit -m y`,
    `git commit -m "$(cat m)" && cd ${WORK} && git commit -m "y"`,
    `git --git-dir=${WORK}/.git commit -m x`,
    `(cd ${OTHER} && git status) && git commit -m x`,
    `pushd ${OTHER} && popd && git commit -m x`,
  ]) {
    expect([command, await asks(command)]).toEqual([command, true]);
  }
});
