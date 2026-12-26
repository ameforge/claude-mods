import type {EngineInterface, Register} from "claude-code";

const COMMAND = "goal-ideas";
const MAX_GOALS = 3;

const PROMPT = [
  "Propose goals for Claude Code's /goal command, from this conversation alone. You have no tools; answer straight away.",
  "Once a goal is set, Claude keeps working turn after turn until a small model judges it met. That model reads the conversation only: it runs no command and opens no file.",
  "",
  `Give at most ${MAX_GOALS} goals for the work in progress, one per scope, smallest first: the next step, the whole task, the whole ticket. Leave out a scope that would repeat another. Give [] when no work is in progress.`,
  "",
  "Write each condition in the language the user writes in, as one paragraph of at most 600 characters that states:",
  "- one measurable end state that Claude can reach alone",
  "- the proof that must be printed in the conversation, such as a command's output and exit code",
  "- what must not change on the way, where the conversation sets such a limit",
  "- last, both stops: or stop when everything left waits for the user or someone else, listing it once, or after 20 turns",
  "",
  "In outside, list what the goal leaves out: each step that needs the user's approval or decision, another person or a later date, and each fact still missing.",
  "Commit, push and pull requests belong in outside, unless the user or the project's instructions let Claude do them without asking.",
  "When the work is vague, use the nearest milestone that can be measured and list in outside what is missing for a better one.",
  "Never invent a command, file, number or date: use only those this conversation shows.",
  "",
  'Reply with JSON only: [{"scope": "2 to 5 words", "condition": "...", "outside": ["..."]}]',
].join("\n");

type Goal = {condition: string; outside: string[]; scope: string};

const oneLine = (value: unknown) =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";

const toGoal = (row: Partial<Record<keyof Goal, unknown>> | null): Goal => ({
  condition: oneLine(row?.condition).replace(/^\/goal\s+/, ""),
  outside: Array.isArray(row?.outside)
    ? row.outside.map(oneLine).filter((item) => item !== "")
    : [],
  scope: oneLine(row?.scope),
});

const readGoals = (reply: string) => {
  try {
    const rows: unknown = JSON.parse(
      reply.slice(reply.indexOf("["), reply.lastIndexOf("]") + 1),
    );
    if (!Array.isArray(rows)) return undefined;
    return rows
      .map(toGoal)
      .filter((goal) => goal.condition !== "")
      .slice(0, MAX_GOALS);
  } catch {
    return undefined;
  }
};

const labelOf = (goal: Goal, index: number) => `${index + 1}. ${goal.scope}`;

const describe = (goal: Goal, index: number) => [
  `${labelOf(goal, index)}: ${goal.condition}`,
  ...goal.outside.map((item) => `   Outside the goal: ${item}`),
];

const askGoals = async ($: EngineInterface) => {
  $.ui.status("goal-ideas: reading the conversation");
  try {
    return await $.model.fork({prompt: PROMPT});
  } finally {
    $.ui.status(undefined);
  }
};

const pick = async ($: EngineInterface, goals: readonly Goal[]) => {
  // $.ui.ask pads a single option with Yes and No.
  if (goals.length === 1) return goals[0]?.condition;
  const labels = goals.map(labelOf);
  try {
    const answer = await $.ui.ask("Which goal should go in the prompt box?", {
      header: "Goal",
      options: labels,
    });
    // Text typed under Other is the person's own goal.
    return goals[labels.indexOf(answer)]?.condition ?? answer;
  } catch {
    return undefined;
  }
};

const fillBox = async ($: EngineInterface, condition: string) => {
  const line = `/goal ${condition}`;
  const box = await $.prompt.read();
  if (box.text.trim() === "" && (await $.prompt.fill({text: line})).isFilled)
    return "The goal is in the prompt box. Edit it, then press Enter to set it.";
  return `The prompt box was left as it is. Copy this line to set the goal:\n${line}`;
};

const goalIdeas = async ($: EngineInterface) => {
  const reply = await askGoals($);
  if (!reply.isAnswered)
    return reply.reason === "nothing-to-fork"
      ? "No finished turn in this conversation yet, so there is no work to propose a goal for."
      : `No goals proposed: the model call failed (${reply.reason}).`;

  const goals = readGoals(reply.text);
  if (goals === undefined)
    return "No goals proposed: the model's reply could not be read. Run the command again.";
  if (goals.length === 0) return "No work in progress to propose a goal for.";

  // $.ui.log draws one line, so a line break in its text shows as a stray character.
  for (const line of goals.flatMap(describe)) $.ui.log(line);
  const condition = await pick($, goals);
  return condition === undefined ? "No goal picked." : fillBox($, condition);
};

export const register: Register = (on) => {
  on("session.start", async ($, e, next) => {
    await $.command.register({
      description:
        "Propose goals for the work in this conversation and put the one you pick in the prompt box for /goal",
      name: COMMAND,
    });
    return next(e);
  });

  on("command.run", {command: COMMAND}, async ($) => ({
    isTextDisplayOnly: true,
    text: await goalIdeas($),
  }));
};
