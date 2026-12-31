import type {EngineInterface, Register} from "claude-code";
import {
  allowRules,
  askingCalls,
  isAllowed,
  repoOff,
  SETTINGS_FILES,
} from "./allowed";
import {ASK_REASON, asksMany, BOTH_REASON} from "./ask-first";
import {bigOutputNote, fillsContext, shortenResults} from "./big-output";
import {type Run, resolveDir} from "./command-line";
import {GIT_REASON, labOrigin, needsGitAsk} from "./git-ask";
import {PREVIEW_REASON, previewFiles, previewQuestion} from "./git-preview";
import {BULLET_REASON, hasBullet, unbullet} from "./no-bullet";
import {CREDIT_REASON, commitOrPrDirs, hasCredit} from "./no-credit";
import {isMd, plainMd} from "./plain-md";
import {
  fileDir,
  leaksPrivate,
  privateTermPattern,
  repoLeaks,
  repoReason,
  termReason,
  termWords,
} from "./private-terms";
import {errorKey, namesError, REPEAT_NOTE} from "./repeat-error";
import {isRecursiveGrep, RG_REASON} from "./rg-only";
import {
  dirtyFiles,
  foreignFiles,
  STAGE_REASON,
  stageQuestion,
  sweepDir,
} from "./stage-guard";
import {listsUnchecked, VERIFY_REASON} from "./verify-first";

// The allow rules for a tool in a folder's .claude settings.
const rulesIn = async (
  $: EngineInterface,
  tool: string,
  root: string,
  files: string[],
) => {
  const texts = await Promise.all(
    files.map((file) => $.fs.read(`${root}/.claude/${file}`).catch(() => "")),
  );
  return allowRules(texts.map(String), tool);
};

// The rules of the repo a cd or git -C moves to. Only its settings.local.json
// counts: a cloned repo's settings.json is someone else's word.
const rulesAt = async ($: EngineInterface, tool: string, dir: string) => {
  const argv = ["git", "-C", dir, "rev-parse", "--show-toplevel"];
  const top = await $.process.run(argv).catch(() => null);
  if (top?.exitCode !== 0) return [];
  return rulesIn($, tool, top.stdout.trim(), ["settings.local.json"]);
};

// A command skips the asking guards when the session folder's .claude settings
// allow all of it, or when each git call the guards ask about is allowed by the
// repo it runs in, whatever else the line holds.
// shortcut: allow rules in ~/.claude/settings.json are not read; read them too if a global allow should quiet the guards.
const allowedHere = async (
  $: EngineInterface,
  tool: string,
  command: string,
) => {
  const cwd = await $.session.cwd();
  const here = await rulesIn($, tool, cwd, SETTINGS_FILES);
  if (isAllowed(command, here)) return true;
  const asking = askingCalls(command);
  const allowed = await Promise.all(
    asking.map(async ({dir, text}) => {
      const rules = dir ? await rulesAt($, tool, resolveDir(dir, cwd)) : here;
      return rules.some((rule) => rule.test(text));
    }),
  );
  return allowed.length > 0 && allowed.every(Boolean);
};

// The off setting plus the guards the session folder switches off.
const offHere = async ($: EngineInterface, off: Set<string>) => {
  try {
    const cwd = await $.session.cwd();
    const text = await $.fs.read(`${cwd}/.claude/settings.local.json`);
    return new Set([...off, ...repoOff(String(text))]);
  } catch {
    return off;
  }
};

// What a guard decides: let the call on, deny it, or ask Run or Cancel first,
// with the deny a Cancel gets.
type Verdict = {deny: string} | {ask: string; declined: string} | undefined;
type Guard = [name: string, check: () => Verdict | Promise<Verdict>];

// The guards in order, minus those the off setting names. A deny ends the run;
// an ask opens the mod's own dialog from tool.call (where cc-plugin-sec-default
// is seated it skips a plugin's classic hooks and tool.check, so a returned ask
// never reaches the person) unless the allow rules cover the command, and a
// failed dialog counts as Cancel.
const runGuards = async (
  $: EngineInterface,
  guards: Guard[],
  allowed: () => Promise<boolean>,
) => {
  for (const [, check] of guards) {
    const verdict = await check();
    if (verdict === undefined) continue;
    if ("deny" in verdict) return verdict;
    if (await allowed()) continue;
    const answer = await $.ui
      .ask(verdict.ask, ["Run", "Cancel"])
      .catch(() => "Cancel");
    if (answer !== "Run") return {deny: verdict.declined};
  }
  return undefined;
};

const gitAsk = async (
  $: EngineInterface,
  command: string,
  lab: RegExp | null,
): Promise<Verdict> => {
  const run: Run = (argv) => $.process.run(argv);
  if (!(await needsGitAsk(command, await $.session.cwd(), run, lab))) return;
  return {ask: `${GIT_REASON}. Run it?`, declined: `Declined: ${GIT_REASON}`};
};

// The files a destructive git command would touch.
const gitPreview = async (
  $: EngineInterface,
  command: string,
): Promise<Verdict> => {
  const run: Run = (argv) => $.process.run(argv);
  const files = await previewFiles(command, await $.session.cwd(), run);
  if (!files.length) return;
  return {ask: previewQuestion(files), declined: `Declined: ${PREVIEW_REASON}`};
};

// A sweep that would stage files this session did not write asks first.
const stageGuard = async (
  $: EngineInterface,
  command: string,
  written: Set<string>,
): Promise<Verdict> => {
  const dir = sweepDir(command);
  if (dir === null) return;
  const target = resolveDir(dir, await $.session.cwd());
  const dirty = await dirtyFiles((argv) => $.process.run(argv), target).catch(
    () => null,
  );
  if (!dirty) return;
  const foreign = foreignFiles(dirty.files, written, dirty.root);
  if (!foreign.length) return;
  const mine = dirty.files.filter((f) => !foreign.includes(f));
  return {
    ask: stageQuestion(foreign),
    declined: `Declined: ${STAGE_REASON}. Stage this session's files by name${mine.length ? `: git add ${mine.join(" ")}` : ""}.`,
  };
};

type Guarded = {lab: RegExp | null; terms: RegExp | null; words: string[]};

// A commit or PR command line holding a private term, run in a lab repo.
const commitLeaks = async ($: EngineInterface, command: string, g: Guarded) => {
  const cwd = await $.session.cwd();
  for (const dir of new Set(commitOrPrDirs(command))) {
    const at = resolveDir(dir, cwd);
    if (
      await leaksPrivate(
        (argv) => $.process.run(argv),
        command,
        at,
        g.terms,
        g.lab,
      )
    )
      return true;
  }
  return false;
};

// A commit message or PR text holding a private term, or a commit or push that
// would publish one from the repo's files: the deny, or undefined.
const gitLeaks = async ($: EngineInterface, command: string, g: Guarded) => {
  if (await commitLeaks($, command, g))
    return {deny: termReason(command, g.terms)};
  const places = await repoLeaks(
    (argv) => $.process.run(argv),
    command,
    await $.session.cwd(),
    g.words,
    g.terms,
    g.lab,
  );
  return places.length ? {deny: repoReason(places)} : undefined;
};

// Text a Write or Edit adds to a file in a lab repo, holding a private term.
const fileLeaks = async (
  $: EngineInterface,
  path: string,
  text: string,
  g: Guarded,
): Promise<Verdict> =>
  (await leaksPrivate(
    (argv) => $.process.run(argv),
    text,
    fileDir(path),
    g.terms,
    g.lab,
  ))
    ? {deny: termReason(text, g.terms)}
    : undefined;

export const register: Register = (on, options) => {
  // Guards named in the `off` setting stand aside, e.g. the asking ones in a vibe repo.
  const off = new Set(termWords(String(options.off ?? "")));
  const lab = labOrigin(String(options.labOwners ?? ""));
  const privateTerms = String(options.privateTerms ?? "");
  const g: Guarded = {
    lab,
    terms: privateTermPattern(privateTerms),
    words: termWords(privateTerms),
  };
  // stage-guard: the paths this session wrote through Write or Edit.
  const written = new Set<string>();
  const isOn = (offSet: Set<string>, guards: Guard[]) =>
    guards.filter(([name]) => !offSet.has(name));
  // repeat-error: how often each failure came back in this session.
  const failures = new Map<string, number>();
  const failedAgain = (key: string) => {
    const count = (failures.get(key) ?? 0) + 1;
    failures.set(key, count);
    return count >= 2;
  };

  // big-output: a REPL or Poll result raises no tool.call, so it is shortened in
  // the row it adds to the conversation. A failed save throws, and the engine
  // then skips this hook and keeps the row whole.
  on("session.append", {door: "tool-result"}, async ($, e, next) => {
    const tool = e.origin.kind === "tool" ? e.origin.tool : "";
    if (tool !== "REPL" && tool !== "Poll") return next(e);
    if ((await offHere($, off)).has("big-output")) return next(e);
    const save = async (name: string, text: string) => {
      const dir =
        (await $.env.get("TEMP")) ?? (await $.env.get("TMPDIR")) ?? "/tmp";
      const path = `${dir.replaceAll("\\", "/")}/guards-big-output/${name}.txt`;
      await $.fs.write(path, text);
      return path;
    };
    const {content} = e.message;
    const short = await shortenResults(content, save);
    return next({...e, message: {...e.message, content: short}});
  });

  // Registered first, so it is the outermost hook and reads every result,
  // the denies of the guards below included. A deny carries no context, so
  // repeat-error adds its note to the deny text.
  on("tool.call", async ($, e, next) => {
    const result = await next(e);
    // A guard denies every command it catches with one text, so its deny
    // counts as repeated only when the same call is sent again.
    const {tool_use_id: _id, ...call} = e;
    const failure =
      result.deny === undefined
        ? result.isError
          ? (result.text ?? "")
          : undefined
        : JSON.stringify(call);
    const repeated =
      failure !== undefined &&
      namesError(failure) &&
      failedAgain(
        errorKey(e.tool, failure, "file_path" in e ? String(e.file_path) : ""),
      ) &&
      !(await offHere($, off)).has("repeat-error");
    if (result.deny !== undefined)
      return repeated ? {deny: `${result.deny}\n\n${REPEAT_NOTE}`} : result;
    const size = result.text?.length ?? 0;
    const isBig = fillsContext(e.tool_use_id, size);
    const notes = [
      ...(repeated ? [REPEAT_NOTE] : []),
      ...(isBig && !(await offHere($, off)).has("big-output")
        ? [bigOutputNote(size)]
        : []),
    ];
    return notes.length
      ? {...result, context: [...(result.context ?? []), ...notes]}
      : result;
  });

  on("tool.call", {tool: ["Bash", "PowerShell"]}, async ($, e, next) => {
    const {command, tool} = e;
    let allowed: Promise<boolean> | undefined;
    // shortcut: rg-only watches Bash only, as its README row says; add PowerShell if grep -r shows up there.
    const guards = isOn(await offHere($, off), [
      [
        "rg-only",
        async () =>
          tool === "Bash" &&
          command.includes("grep") &&
          isRecursiveGrep(command, await $.session.cwd())
            ? {deny: RG_REASON}
            : undefined,
      ],
      [
        "no-credit",
        () => (hasCredit(command) ? {deny: CREDIT_REASON} : undefined),
      ],
      ["private-terms", () => gitLeaks($, command, g)],
      ["git-preview", () => gitPreview($, command)],
      ["stage-guard", () => stageGuard($, command, written)],
      ["git-ask", () => gitAsk($, command, lab)],
    ]);
    return (
      (await runGuards($, guards, () => {
        allowed ??= allowedHere($, tool, command);
        return allowed;
      })) ?? next(e)
    );
  });

  on("tool.call", {tool: ["Write", "Edit"]}, async ($, e, next) => {
    const path = e.file_path;
    const offSet = await offHere($, off);
    const added = e.tool === "Write" ? e.content : e.new_string;
    // plain-md and no-bullet fix the text instead of denying, so the write lands on the first try.
    const file =
      e.tool === "Edit" && isMd(path)
        ? String(await $.fs.read(path).catch(() => ""))
        : "";
    const old = e.tool === "Edit" ? e.old_string : "";
    const plain = offSet.has("plain-md")
      ? added
      : (plainMd(path, added, file, old) ?? added);
    const text = offSet.has("no-bullet") ? plain : unbullet(path, plain);
    const call =
      text === added
        ? e
        : e.tool === "Write"
          ? {...e, content: text}
          : {...e, new_string: text};
    const guards = isOn(offSet, [
      [
        "no-bullet",
        () => (hasBullet(text) ? {deny: BULLET_REASON} : undefined),
      ],
      ["private-terms", () => fileLeaks($, path, text, g)],
    ]);
    const denied = await runGuards($, guards, async () => false);
    if (denied) return denied;
    written.add(path);
    return next(call);
  });

  // A main-loop answer that lists unchecked items, asks two or more questions,
  // or both, gets one follow-up prompt; its answer is never followed up again.
  let isFollowingUp = false;
  on("turn.complete", async ($, e, next) => {
    const result = await next(e);
    if (e.agentId !== undefined || e.reason !== "answer") return result;
    if (isFollowingUp) isFollowingUp = false;
    else {
      const unchecked = listsUnchecked(e.answer);
      const asking = asksMany(e.answer);
      if (unchecked || asking) {
        const offSet = await offHere($, off);
        const verify = unchecked && !offSet.has("verify-first");
        const ask = asking && !offSet.has("ask-first");
        const text =
          verify && ask
            ? BOTH_REASON
            : verify
              ? VERIFY_REASON
              : ask
                ? ASK_REASON
                : undefined;
        if (text) {
          isFollowingUp = true;
          void $.prompt.submit({text});
        }
      }
    }
    return result;
  });
};
