import type {Register} from "claude-code";

const COMMAND = "orca-reload";

const opened = (out: {exitCode: unknown; stdout: string}) => {
  try {
    return out.exitCode === 0 && JSON.parse(out.stdout).ok === true;
  } catch {
    return false;
  }
};

export const register: Register = (on) => {
  on("session.start", async ($, e, next) => {
    await $.command.register({
      description:
        "Resume this session in a new Orca tab under the selected Claude profile, then close this tab",
      name: COMMAND,
    });
    return next(e);
  });

  // Orca links every profile's projects/ to ~/.claude/projects and its claude shell function
  // reads the selected profile at each launch, so a new tab's `claude --resume` is all it takes.
  on("command.run", {command: COMMAND}, async ($) => {
    const handle = await $.env.get("ORCA_TERMINAL_HANDLE");
    const worktree = await $.env.get("ORCA_WORKTREE_ID");
    if (!handle || !worktree)
      return {text: "Not an Orca terminal, nothing done."};

    const id = await $.session.id();
    const created = await $.process.run([
      "orca",
      "terminal",
      "create",
      "--worktree",
      `id:${worktree}`,
      "--focus",
      "--json",
      "--command",
      `claude --resume ${id}`,
    ]);
    if (!opened(created))
      return {
        text: `Opening the new tab failed, this tab stays open: ${created.stderr || created.stdout}`,
      };

    await $.process.run([
      "orca",
      "terminal",
      "close",
      "--terminal",
      handle,
      "--tab",
      "--json",
    ]);
    return {text: "Resumed in a new tab."};
  }).catch((_$, e, next) =>
    next.called
      ? next(e)
      : {
          text: "orca-reload failed before closing anything, this tab stays open.",
        },
  );
};
