import type {
  EngineInterface,
  PromptMedia,
  Register,
  SessionMessage,
  Timer,
} from "claude-code";
import {
  errorText,
  nameSession,
  pad,
  stampedTitle,
  type TranscriptIo,
} from "./naming";

const MINUTE_MS = 60_000;
const POLL_MS = 30_000;
// A conversation smaller than this costs little to re-cache, so the mod
// leaves it alone.
const MIN_CONTEXT_TOKENS = 50_000;
// A fork that read at least this much from the cache found it warm, as
// cache-keepalive judges its own refresh.
const MIN_CACHE_READ_TOKENS = 1_000;
// Rows read back from the transcript's end when looking for the cache tier.
const TIER_SCAN_ROWS = 400;
// Stored handoffs nobody came back for are dropped after this long.
const STORE_MAX_AGE_MS = 7 * 24 * 60 * MINUTE_MS;
const STORE_PREFIX = "handoff:";
const NO_HANDOFF = "NO_HANDOFF";
const IMAGE_TAG = /\[Image #\d+\]/g;

// A model that opens with the Ticket: line HANDOFF_PROMPT asks for may still
// mean the work is finished.
const isFinished = (reply: string) =>
  reply.replace(/^[\s*_`#>-]*Ticket\b.*\n?/i, "").trim() === NO_HANDOFF;
// How long Haiku may take on a handoff before the held prompts go back.
const REBUILD_TIMEOUT_MS = 2 * MINUTE_MS;

const HANDOFF_PROMPT = [
  "This session has been idle and its prompt cache is about to expire.",
  "Write a handoff note so a fresh session can resume this work without the transcript.",
  "Cover: the goal, what is done, decisions made and why, files and paths touched,",
  "open questions, and the exact next step. Plain Markdown, at most 400 words, no preamble.",
  "Open with one line, Ticket: KEY, naming the Jira ticket this session works on now, the most specific one (a subtask over its parent),",
  "or Ticket: none when the work is not about a ticket.",
  `If the work is finished and nothing is left to resume, reply with exactly ${NO_HANDOFF} and nothing else.`,
].join(" ");

type CacheTier = "1h" | "5m" | "unknown";
type ColdAction = "new" | "notice" | "off";
// fromSessionId marks a handoff already carried into a new conversation, kept
// under that conversation's id until its first prompt.
type StoredHandoff = {
  text: string;
  writtenAt: number;
  cwd: string;
  fromSessionId?: string;
};

// The settings: coldAction from /plugin configure, the timings from the
// environment so a live test can shorten them.
const config = {
  cacheTtlMs: 60 * MINUTE_MS,
  coldAction: "new" as ColdAction,
  // The slash command's name: cache-handoff when another plugin owns handoff.
  command: "handoff",
  // warmHandoff from /plugin configure: fork a handoff at [54m].
  isWarmHandoff: false,
  leadMs: 6 * MINUTE_MS,
};

// The main loop's idle clock; the module's own, so a reload starts it over.
const idle = {
  // A fork read the cache and so refreshed it, the handoff's own or another
  // plugin's such as cache-keepalive's: the cache goes cold one TTL after the
  // later of this and the last turn.
  forkedAt: undefined as number | undefined,
  heldPrompts: [] as {
    // Where the prompt's images and files were saved, for the resend to name.
    files: readonly string[];
    isMediaLost: boolean;
    isRelayed: boolean;
    text: string;
  }[],
  isArmed: false,
  isColdHandled: false,
  isDisabled: false,
  // The fork said the work is finished: nothing to do at cold.
  isFinished: false,
  isInTurn: false,
  isNoticeShown: false,
  // A prompt typed while the handoff forks: turn.start cannot tell that turn
  // from the fork's own, so prompt.submit marks it.
  isPromptedWhileWriting: false,
  // Haiku is writing a handoff; the person's prompts wait in heldPrompts.
  isRebuilding: false,
  isWriting: false,
  lastTurnEndAt: undefined as number | undefined,
  // The conversation the mod's own /clear ends, whose session.end is no
  // person's /clear.
  modClearedId: undefined as string | undefined,
  // The handoff the next typed prompt of the new conversation carries, and
  // the store key it came from.
  pendingHandoff: undefined as string | undefined,
  pendingKey: undefined as string | undefined,
  // Why the mod sits out the current gap, or undefined while it watches it.
  skipReason: undefined as string | undefined,
  transcriptPath: undefined as string | undefined,
  // Main turns started so far, so a rebuild sees one that ran meanwhile.
  turnStarts: 0,
};

let poller: Timer | undefined;
let lastPollAt = 0;

const storeKey = (sessionId: string) => `${STORE_PREFIX}${sessionId}`;

const readStored = async (
  $: EngineInterface,
  key: string,
): Promise<StoredHandoff | undefined> => {
  const value = (await $.store.get(key)) as Partial<StoredHandoff> | undefined;
  return typeof value?.text === "string" && typeof value.writtenAt === "number"
    ? {
        cwd: String(value.cwd ?? ""),
        text: value.text,
        writtenAt: value.writtenAt,
        ...(typeof value.fromSessionId === "string" && {
          fromSessionId: value.fromSessionId,
        }),
      }
    : undefined;
};

const pruneStore = async ($: EngineInterface, now: number) => {
  for (const key of await $.store.keys()) {
    if (!key.startsWith(STORE_PREFIX)) continue;
    const stored = await readStored($, key);
    if (stored === undefined || now - stored.writtenAt > STORE_MAX_AGE_MS)
      await $.store.delete(key);
  }
};

const minutesToMs = (value: string | undefined, fallbackMs: number) => {
  const minutes = Number(value);
  return value !== undefined && Number.isFinite(minutes) && minutes > 0
    ? minutes * MINUTE_MS
    : fallbackMs;
};

// The tier of the newest main-thread cache write; a turn that only read the
// cache writes nothing, so older rows are searched until one wrote.
const cacheTier = (transcript: string): CacheTier => {
  const rows = transcript.split("\n");
  for (
    let i = rows.length - 1;
    i >= 0 && i >= rows.length - TIER_SCAN_ROWS;
    i--
  ) {
    const row = rows[i];
    if (row === undefined || !row.includes('"cache_creation"')) continue;
    try {
      const entry = JSON.parse(row);
      if (entry.type !== "assistant" || entry.isSidechain) continue;
      const written = entry.message?.usage?.cache_creation;
      if (written?.ephemeral_1h_input_tokens > 0) return "1h";
      if (written?.ephemeral_5m_input_tokens > 0) return "5m";
    } catch {
      // a row still being written
    }
  }
  return "unknown";
};

const homeDir = async ($: EngineInterface) => {
  return (await $.env.get("USERPROFILE")) ?? (await $.env.get("HOME")) ?? "";
};

// classic.Stop may not reach this plugin (an organization's managed settings
// keep it from installed plugins), so the path is also derived the way Claude
// Code names its project folders.
const transcriptPath = async ($: EngineInterface) => {
  if (idle.transcriptPath !== undefined) return idle.transcriptPath;
  const project = (await $.session.root()).replace(/[^a-zA-Z0-9]/g, "-");
  const configDir =
    (await $.env.get("CLAUDE_CONFIG_DIR")) ?? `${await homeDir($)}/.claude`;
  return `${configDir}/projects/${project}/${await $.session.id()}.jsonl`;
};

const transcriptIo = async ($: EngineInterface): Promise<TranscriptIo> => ({
  log: (text) => $.ui.log(`cache-handoff: ${text}`),
  path: await transcriptPath($),
  read: (path) => $.fs.read(path),
  rename: () => $.command.run({command: "rename"}),
  run: (argv) => $.process.run(argv),
});

// The fields that decide the tier, as `rg -n -o` prints them: `<row>:<field>`.
// Quotes inside a message are escaped, so only a row's own fields match.
const TIER_FIELDS = '"isSidechain":true|"ephemeral_(1h|5m)_input_tokens":[1-9]';

// The tier of the newest main-thread row that wrote the cache.
const tierOfFields = (printed: string): CacheTier => {
  const rows = new Map<number, string>();
  for (const line of printed.split("\n")) {
    const at = line.indexOf(":");
    const row = Number(line.slice(0, at));
    if (at > 0) rows.set(row, (rows.get(row) ?? "") + line.slice(at + 1));
  }
  for (const row of [...rows.keys()].sort((a, b) => b - a)) {
    const fields = rows.get(row) ?? "";
    if (fields.includes('"isSidechain"')) continue;
    if (fields.includes("_1h_")) return "1h";
    if (fields.includes("_5m_")) return "5m";
  }
  return "unknown";
};

const readTier = async ($: EngineInterface): Promise<CacheTier> => {
  const path = await transcriptPath($);
  try {
    const found = await $.process.run([
      "rg",
      "--no-config",
      "-n",
      "-o",
      "-e",
      TIER_FIELDS,
      "--",
      path,
    ]);
    if (found.exitCode <= 1) return tierOfFields(found.stdout);
  } catch {
    // no rg on PATH
  }
  try {
    return cacheTier(String(await $.fs.read(path)));
  } catch {
    return "unknown";
  }
};

// A note rewords the last answer, which a short reply such as "ok to 2" points at.
const withLastAnswer = (note: string, messages: readonly SessionMessage[]) => {
  const answer = messages
    .findLast((m) => m.role === "assistant" && m.text.trim() !== "")
    ?.text.trim();
  return answer === undefined
    ? note
    : `${note}\n\nClaude's last answer, word for word:\n\n${answer}`;
};

const writeHandoff = async ($: EngineInterface, now: number) => {
  const forked = await $.model.fork({prompt: HANDOFF_PROMPT});
  if (!forked.isAnswered) {
    $.ui.log(`cache-handoff: no handoff written (${forked.reason})`);
    return;
  }
  if (idle.isPromptedWhileWriting) {
    // The person came back while the fork ran: the handoff is moot, and their
    // own turn arms the next one.
    idle.isColdHandled = true;
    $.ui.log("cache-handoff: the person is back, no handoff kept");
    return;
  }
  idle.forkedAt = now;
  if (isFinished(forked.text)) {
    idle.isFinished = true;
    $.ui.log("cache-handoff: the work is finished, no handoff kept");
    return;
  }
  const stored: StoredHandoff = {
    cwd: await $.session.cwd(),
    text: withLastAnswer(forked.text, await $.session.messages()),
    writtenAt: now,
  };
  await $.store.set(storeKey(await $.session.id()), stored);
  $.ui.toast(`Cache handoff written at ${clockTime(now)}.`);
};

const clockTime = (ms: number) => {
  const at = new Date(ms);
  return `${pad(at.getHours())}:${pad(at.getMinutes())}`;
};

const dateTime = (ms: number) => {
  const at = new Date(ms);
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${clockTime(ms)}`;
};

const coldNotice = (coldAt: number, stored: StoredHandoff | undefined) => {
  const cold = `Cache went cold at ${clockTime(coldAt)}`;
  if (stored === undefined) {
    return `${cold}. Run /clear first to keep the next prompt cheap.`;
  }
  return `${cold}. Run /${config.command} now to continue from the handoff of ${clockTime(stored.writtenAt)}.`;
};

const showNotice = ($: EngineInterface, text: string) => {
  // The status line stays until the person is back; a toast of the same
  // text would only repeat it.
  idle.isNoticeShown = true;
  $.ui.status(text);
};

const endGap = () => {
  idle.transcriptPath = undefined;
  idle.lastTurnEndAt = undefined;
  idle.isArmed = false;
};

// Swaps the cold conversation for a new one that the handoff opens, named
// after the old one, so the next prompt caches the handoff, not the transcript.
const startFromHandoff = async (
  $: EngineInterface,
  key: string,
  stored: StoredHandoff,
  now: number,
) => {
  const oldId = await $.session.id();
  // Named before the clear, so the new conversation gets a name worth
  // recognising.
  const title = await nameSession(await transcriptIo($), stored.text);
  idle.modClearedId = oldId;
  await $.command.run({command: "clear"});
  endGap();
  // Kept under the new conversation's id, so a Claude Code restarted before
  // its first prompt still shows and carries the handoff.
  const newKey = storeKey(await $.session.id());
  await $.store.set(newKey, {...stored, fromSessionId: oldId});
  if (newKey !== key) await $.store.delete(key);
  else $.ui.log("cache-handoff: /clear kept the session id", {to: "debug"});
  if (title !== undefined) {
    // The new conversation is already open and carries the handoff, so a
    // refused rename only leaves it unnamed.
    try {
      await $.command.run({
        args: stampedTitle(title, now),
        command: "rename",
      });
    } catch (error) {
      $.ui.log(
        `cache-handoff: could not rename the new conversation: ${errorText(error)}`,
      );
    }
  }
  await carryHandoff($, newKey, stored, oldId);
};

// The command that reopens a conversation in the permission mode of this one.
const resumeCommand = async ($: EngineInterface, id: string) => {
  const command = `claude --resume ${id}`;
  // This runs after /clear, so a failed read must not lose the handoff.
  try {
    const mode = await $.state.get({key: "mode", plugin: "engine"});
    return mode.value === "bypassPermissions"
      ? `${command} --dangerously-skip-permissions`
      : command;
  } catch {
    return command;
  }
};

// Readies the new conversation's first typed prompt to carry the handoff, and
// shows the handoff on its screen, which is otherwise blank.
const carryHandoff = async (
  $: EngineInterface,
  key: string,
  stored: StoredHandoff,
  oldId: string,
) => {
  const reopen = await resumeCommand($, oldId);
  idle.pendingKey = key;
  idle.pendingHandoff = [
    `<handoff from="session ${oldId}" written="${dateTime(stored.writtenAt)}">`,
    stored.text,
    "</handoff>",
    `The previous conversation is still there: ${reopen}`,
  ].join("\n");
  // A notice the model never reads, since the first prompt already carries it.
  try {
    const notice = [
      `Handoff from the previous conversation, written ${dateTime(stored.writtenAt)}:`,
      "",
      stored.text,
      "",
      `Full conversation: ${reopen}`,
    ].join("\n");
    const appended = await $.session.append({
      message: {content: [{text: notice, type: "text"}], type: "system"},
    });
    if (appended.deny !== undefined)
      $.ui.log(
        `cache-handoff: the handoff notice was refused: ${appended.deny}`,
      );
  } catch (error) {
    $.ui.log(`cache-handoff: could not show the handoff: ${errorText(error)}`);
  }
  // With the date, since a restart can show it the next day; a resumed screen
  // may not redraw the notice, so /handoff prints it.
  showNotice(
    $,
    `Continued from the handoff of ${dateTime(stored.writtenAt)}. Your next prompt includes it; /${config.command} shows it.`,
  );
};

// The fields of a main-thread reply's row that say when it ended and how big
// the context was, as `rg -n -o` prints them.
const TURN_FIELDS =
  '"isSidechain":true|"type":"assistant"|"timestamp":"[^"]+"|"(input_tokens|cache_creation_input_tokens|cache_read_input_tokens)":[0-9]+';

// The end and context size of the transcript's newest main-thread reply, or
// undefined for a session with none.
const lastReplyOf = (printed: string) => {
  const rows = new Map<number, string[]>();
  for (const line of printed.split("\n")) {
    const at = line.indexOf(":");
    if (at > 0) {
      const row = Number(line.slice(0, at));
      rows.set(row, [...(rows.get(row) ?? []), line.slice(at + 1)]);
    }
  }
  for (const row of [...rows.keys()].sort((a, b) => b - a)) {
    const fields = rows.get(row) ?? [];
    if (
      fields.includes('"isSidechain":true') ||
      !fields.includes('"type":"assistant"')
    )
      continue;
    const value = (name: string) =>
      fields
        .find((field) => field.startsWith(`"${name}":`))
        ?.slice(name.length + 3);
    const tokens = [
      "input_tokens",
      "cache_creation_input_tokens",
      "cache_read_input_tokens",
    ]
      .map((name) => Number(value(name) ?? 0))
      .reduce((sum, n) => sum + n, 0);
    const at = Date.parse(String(value("timestamp")).replace(/"/g, ""));
    // A synthetic reply (an API error) carries no usage.
    if (tokens > 0 && Number.isFinite(at)) return {at, tokens};
  }
  return undefined;
};

const readLastReply = async ($: EngineInterface) => {
  const path = await transcriptPath($);
  try {
    const found = await $.process.run([
      "rg",
      "--no-config",
      "-n",
      "-o",
      "-e",
      TURN_FIELDS,
      "--",
      path,
    ]);
    // The first 4 MiB are kept, so a cut output may miss the newest reply.
    if (found.exitCode > 1 || found.isStdoutTruncated) return undefined;
    return lastReplyOf(found.stdout);
  } catch {
    // no rg on PATH
  }
  try {
    const pattern = new RegExp(TURN_FIELDS, "g");
    const printed = String(await $.fs.read(path))
      .split("\n")
      .flatMap((row, i) =>
        [...row.matchAll(pattern)].map(([match]) => `${i + 1}:${match}`),
      )
      .join("\n");
    return lastReplyOf(printed);
  } catch {
    return undefined;
  }
};

const COMPACT_SUMMARY =
  "This session is being continued from a previous conversation";
const TOOL_LINE_CHARS = 160;

const oneLine = (text: string) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > TOOL_LINE_CHARS
    ? `${line.slice(0, TOOL_LINE_CHARS)}...`
    : line;
};

// The conversation since its last compaction: the person's and Claude's text,
// each tool call and its result on one line.
const filteredTranscript = (messages: readonly SessionMessage[]) => {
  const start = messages.findLastIndex(
    (m) => m.role === "user" && m.text.startsWith(COMPACT_SUMMARY),
  );
  return messages
    .slice(Math.max(start, 0))
    .flatMap((m) => [
      ...(m.text.trim() === ""
        ? []
        : [`${m.role === "user" ? "User" : "Claude"}: ${m.text.trim()}`]),
      ...m.toolUses.map(
        (use) =>
          `[${use.tool} ${oneLine(JSON.stringify(use.input))}] -> ${oneLine(use.text ?? "")}`,
      ),
    ])
    .join("\n\n");
};

const offerStored = ($: EngineInterface, stored: StoredHandoff) => {
  showNotice(
    $,
    `Handoff from ${dateTime(stored.writtenAt)} stored. Run /${config.command} now to continue from it.`,
  );
};

const clearNotice = ($: EngineInterface) => {
  idle.isNoticeShown = false;
  $.ui.status(undefined);
};

const coldAt = (lastTurnEndAt: number) =>
  Math.max(lastTurnEndAt, idle.forkedAt ?? 0) + config.cacheTtlMs;

// The prompt that opens the new conversation, which carries the handoff once.
const withPendingHandoff = async ($: EngineInterface, text: string) => {
  if (idle.pendingHandoff === undefined) return text;
  const carried = `${idle.pendingHandoff}\n\n${text}`;
  if (idle.pendingKey !== undefined) await $.store.delete(idle.pendingKey);
  idle.pendingHandoff = undefined;
  idle.pendingKey = undefined;
  return carried;
};

// The box keeps the spaces typed around a prompt, so they go with it.
const withoutLine = (text: string, prompt: {text: string}) => {
  const typed = prompt.text.trim().replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  return `\n${text}\n`
    .replace(new RegExp(`\\n[^\\S\\n]*${typed}[^\\S\\n]*\\n`), "\n")
    .slice(1, -1);
};

// Claude Code puts a dropped prompt back in the box; the mod keeps its own copy.
const takeOutOfBox = async (
  $: EngineInterface,
  held: (typeof idle.heldPrompts)[number],
) => {
  const box = await $.prompt.read();
  if (!idle.heldPrompts.includes(held)) return;
  const text = withoutLine(box.text, held);
  if (text !== box.text) await $.prompt.fill({text});
};

// A plugin's prompt carries no attachments, so the resend names each saved file
// where its tag stood.
export const withFiles = (text: string, files: readonly string[]) => {
  const left = files.map((path) => `[Attached file, read it: ${path}]`);
  const named = text.replace(IMAGE_TAG, (tag) => left.shift() ?? tag);
  return [named, ...left].join("\n");
};

// Where the attachments were saved, or undefined when one could not be kept.
const saveMedia = async (
  $: EngineInterface,
  attachments: readonly {id?: string}[],
) => {
  const files: string[] = [];
  try {
    for (const {id} of attachments) {
      if (id === undefined) return undefined;
      let base64 = "";
      let mediaType = "";
      let offset: number | undefined = 0;
      while (offset !== undefined) {
        const slice: PromptMedia = await $.prompt.media({id, offset});
        if (slice.base64 === undefined) return undefined;
        base64 += slice.base64;
        mediaType = slice.mediaType;
        offset = slice.next;
      }
      const dir =
        (await $.env.get("TEMP")) ?? (await $.env.get("TMPDIR")) ?? "/tmp";
      const path = `${dir}/cache-handoff-${id}.${mediaType.split("/")[1]}`;
      await $.fs.write(path, {base64});
      files.push(path);
    }
    return files;
  } catch (error) {
    $.ui.log(`cache-handoff: could not save an image: ${errorText(error)}`);
    return undefined;
  }
};

// Prompts held while Haiku wrote are sent again, so one Enter is enough. Only
// with a handoff offered (notice) does a typed one go back to the box, so the
// person can pick /handoff now over the old conversation, and one whose image
// or file could not be saved, so the person adds it again.
const returnHeldPrompts = async (
  $: EngineInterface,
  isHandoffOffered: boolean,
) => {
  const held = idle.heldPrompts;
  idle.heldPrompts = [];
  const toBox = held.filter(
    (p) => !p.isRelayed && (isHandoffOffered || p.isMediaLost),
  );
  const sent = held.filter((p) => !toBox.includes(p));
  // The mod's own submit skips its own prompt.submit hook, so it carries the
  // handoff here.
  for (const prompt of sent)
    void $.prompt
      .submit({
        asUser: true,
        text: await withPendingHandoff($, withFiles(prompt.text, prompt.files)),
      })
      .catch((error) =>
        $.ui.log(
          `cache-handoff: could not send the held prompt again: ${errorText(error)}`,
        ),
      );
  // Claude Code puts dropped prompts back one per line; take out those sent.
  const box = await $.prompt.read();
  const draft = sent.filter((p) => !p.isRelayed).reduce(withoutLine, box.text);
  const typed = toBox
    .filter((p) => !draft.includes(p.text))
    .map((p) => withFiles(p.text, p.files));
  const text = [...typed, ...(draft.trim() === "" ? [] : [draft])].join("\n\n");
  if (text === box.text) return;
  const filled = await $.prompt.fill({text});
  if (!filled.isFilled)
    $.ui.log(`cache-handoff: could not update the prompt box to:\n\n${text}`);
};

// Haiku writes the handoff from the transcript, never the session's model,
// whose fork would re-cache the whole transcript.
const buildHandoff = async ($: EngineInterface, key: string, now: number) => {
  idle.isRebuilding = true;
  const turnStarts = idle.turnStarts;
  let isOffered = false;
  try {
    const messages = await $.session.messages();
    const transcript = filteredTranscript(messages);
    if (transcript === "") {
      $.ui.log("cache-handoff: no messages to build a handoff from");
      return;
    }
    showNotice(
      $,
      "cache-handoff: building a handoff from the transcript, a few seconds...",
    );
    // A model blocked by managed settings rejects instead of resolving.
    const reply = await $.model
      .complete({
        effort: "low",
        maxTokens: 4096,
        model: "haiku",
        prompt: `<transcript>\n${transcript}\n</transcript>\n\n${HANDOFF_PROMPT}`,
        timeoutMs: REBUILD_TIMEOUT_MS,
      })
      .catch((error: unknown) => ({
        isAnswered: false as const,
        reason: errorText(error),
      }));
    // A turn the person did not type, such as a peer's message, ran meanwhile
    // and cached the old conversation again: the handoff is moot.
    if (idle.turnStarts !== turnStarts) {
      $.ui.log("cache-handoff: a turn ran while Haiku wrote, no handoff kept");
      return;
    }
    if (!reply.isAnswered) {
      showNotice(
        $,
        `cache-handoff: no handoff built (${reply.reason}); the session is kept as it is.`,
      );
      return;
    }
    if (isFinished(reply.text)) {
      clearNotice($);
      $.ui.log("cache-handoff: the work is finished, no handoff built");
      return;
    }
    const stored: StoredHandoff = {
      cwd: await $.session.cwd(),
      text: withLastAnswer(reply.text, messages),
      writtenAt: now,
    };
    await $.store.set(key, stored);
    if (config.coldAction === "new") {
      try {
        await startFromHandoff($, key, stored, now);
        return;
      } catch (error) {
        $.ui.log(
          `cache-handoff: could not open a new conversation: ${errorText(error)}`,
        );
      }
    }
    offerStored($, stored);
    isOffered = true;
  } finally {
    idle.isRebuilding = false;
    await returnHeldPrompts($, isOffered);
  }
};

// A resumed session whose cache went cold with no handoff written, so only a
// session that is reopened pays for one.
const rebuildIfCold = async ($: EngineInterface, key: string) => {
  const last = await readLastReply($);
  const now = await $.clock.now();
  if (
    last === undefined ||
    now - last.at < config.cacheTtlMs ||
    last.tokens < MIN_CONTEXT_TOKENS
  )
    return;
  idle.isColdHandled = true;
  await buildHandoff($, key, now);
};

// The person's first prompt after a watched gap went cold, in a session that
// stayed open: no session.start comes, so the prompt starts the rebuild.
const isColdPrompt = async ($: EngineInterface) =>
  config.coldAction !== "off" &&
  idle.isArmed &&
  !idle.isInTurn &&
  idle.lastTurnEndAt !== undefined &&
  (await $.clock.now()) >= coldAt(idle.lastTurnEndAt);

const startRebuild = async ($: EngineInterface) => {
  idle.isArmed = false;
  idle.isColdHandled = true;
  idle.isRebuilding = true;
  const now = await $.clock.now();
  const key = storeKey(await $.session.id());
  // After the hook, so /clear finds the session idle.
  $.clock.after(0, () => {
    void buildHandoff($, key, now).catch((error) =>
      $.ui.log(`cache-handoff: could not build a handoff: ${errorText(error)}`),
    );
  });
};

const COMPACT_SKIP_REASON =
  "The cache is cold, so Haiku writes a handoff instead of a full-price compaction.";

const HOLD_REASON =
  "cache-handoff is building a handoff from the transcript and takes this prompt on once it is ready; no need to send it again.";

const HOLD_MEDIA_REASON =
  "cache-handoff is building a handoff from the transcript. Its attachments are not kept, so this prompt comes back to the box once the handoff is ready: add them again and send it.";

const LOST_IMAGE_REASON =
  "cache-handoff: an [Image #N] tag in this prompt is only text now, since its image was not kept through the handoff. Delete the tag, paste the image again and send it.";

// A held prompt comes back to the box as text, its image tags tied to no image.
const isImageLost = (e: {
  text: string;
  attachments?: readonly {type: string}[];
}) =>
  (e.text.match(IMAGE_TAG)?.length ?? 0) >
  (e.attachments?.filter((a) => a.type === "image").length ?? 0);

const handoffIfDue = async ($: EngineInterface, now: number) => {
  if (
    !idle.isArmed ||
    now - (idle.lastTurnEndAt ?? now) < config.cacheTtlMs - config.leadMs
  )
    return;
  // Disarm before forking: the fork reads the cache and so refreshes its TTL,
  // and only a real turn may arm the next handoff.
  idle.isArmed = false;
  // Past the TTL (the machine slept through the lead) the cache is already
  // cold: a fork would re-cache the whole transcript, so the notice comes alone.
  if (now - (idle.lastTurnEndAt ?? now) >= config.cacheTtlMs) {
    $.ui.log("cache-handoff: cache already cold, no handoff written");
    return;
  }
  idle.isWriting = true;
  idle.isPromptedWhileWriting = false;
  try {
    // The turn's end may have come before its cache write reached the
    // transcript, so the tier is read again here.
    if ((await readTier($)) === "5m") {
      idle.isColdHandled = true;
      $.ui.log("cache-handoff: 5 minute cache tier, no handoff written");
      return;
    }
    await writeHandoff($, now);
  } finally {
    idle.isWriting = false;
  }
};

// After the handoff step, so the cold time counts the fork's refresh.
const actIfCold = async ($: EngineInterface, now: number) => {
  if (
    config.coldAction === "off" ||
    idle.isFinished ||
    idle.isColdHandled ||
    idle.isArmed
  )
    return;
  if (idle.lastTurnEndAt === undefined) return;
  const coldTime = coldAt(idle.lastTurnEndAt);
  if (now < coldTime) return;
  idle.isColdHandled = true;
  const key = storeKey(await $.session.id());
  const stored = await readStored($, key);
  if (config.coldAction === "new" && stored !== undefined) {
    try {
      await startFromHandoff($, key, stored, now);
      return;
    } catch (error) {
      $.ui.log(
        `cache-handoff: could not open a new conversation: ${errorText(error)}`,
      );
    }
  }
  showNotice($, coldNotice(coldTime, stored));
};

// A gap past the TTL that ended with no handoff, notice or log line leaves its
// reason in the transcript, so a silent miss can be traced afterwards.
const reportSilentGap = ($: EngineInterface, now: number) => {
  if (idle.lastTurnEndAt === undefined) return;
  const gapMs = now - idle.lastTurnEndAt;
  if (gapMs < config.cacheTtlMs) return;
  const why = idle.isInTurn
    ? "the previous turn never completed"
    : idle.isArmed
      ? !config.isWarmHandoff
        ? config.coldAction === "off"
          ? "coldAction off"
          : "the turn did not start from the person's prompt"
        : `still armed, last poll ${Math.round((now - lastPollAt) / MINUTE_MS)} minutes ago`
      : idle.skipReason;
  if (why !== undefined)
    $.ui.log(
      `cache-handoff: ${Math.round(gapMs / MINUTE_MS)} minute idle gap, no handoff: ${why}`,
    );
};

const poll = async ($: EngineInterface) => {
  const now = await $.clock.now();
  lastPollAt = now;
  if (
    !config.isWarmHandoff ||
    idle.isInTurn ||
    idle.isWriting ||
    idle.lastTurnEndAt === undefined
  )
    return;
  await handoffIfDue($, now);
  await actIfCold($, now);
};

// Starts the poll, or starts it again when it has gone quiet: no session.start
// fires after /clear, so a turn is the next chance to notice.
const ensurePoller = async ($: EngineInterface) => {
  const now = await $.clock.now();
  if (poller !== undefined && now - lastPollAt < 3 * POLL_MS) return;
  poller?.cancel();
  lastPollAt = now;
  poller = $.clock.every(POLL_MS, () => void poll($));
};

const handoffCommand = async ($: EngineInterface, args: string) => {
  const word = args.trim().toLowerCase();
  if (word === "off") {
    idle.isDisabled = true;
    idle.isArmed = false;
    return "cache-handoff is off for this session.";
  }
  if (word === "on") {
    idle.isDisabled = false;
    return "cache-handoff is on from the next turn.";
  }
  if (word === "" && idle.pendingHandoff !== undefined)
    return `Your next prompt opens with this handoff:\n\n${idle.pendingHandoff}`;
  const key = storeKey(await $.session.id());
  const stored = await readStored($, key);
  if (word === "now") {
    if (stored === undefined) return "No handoff is stored for this session.";
    // $.command.run waits for the session to be idle, which it is not while
    // this command runs, so the switch happens just after.
    $.clock.after(0, () => {
      void (async () => {
        try {
          idle.isColdHandled = true;
          await startFromHandoff($, key, stored, await $.clock.now());
        } catch (error) {
          $.ui.toast(
            `cache-handoff: could not open the new conversation: ${errorText(error)}`,
          );
        }
      })();
    });
    return `Opening a new conversation from the handoff of ${clockTime(stored.writtenAt)}.`;
  }
  const state = idle.isDisabled
    ? "off"
    : idle.isArmed
      ? "armed"
      : "waiting for the next turn";
  const handoff =
    stored === undefined
      ? "No handoff stored."
      : `Handoff from ${clockTime(stored.writtenAt)} stored.`;
  return `cache-handoff: ${state}. ${handoff} coldAction: ${config.coldAction}. Usage: /${config.command} off | on | now`;
};

export const register: Register = (on, options) => {
  const action = options.coldAction;
  // 0.3.0 called the default new-session.
  config.coldAction = action === "notice" || action === "off" ? action : "new";
  config.isWarmHandoff = options.warmHandoff === "on";

  on("session.start", async ($, e, next) => {
    config.cacheTtlMs = minutesToMs(
      await $.env.get("CACHE_HANDOFF_TTL_MIN"),
      60 * MINUTE_MS,
    );
    config.leadMs = minutesToMs(
      await $.env.get("CACHE_HANDOFF_LEAD_MIN"),
      6 * MINUTE_MS,
    );
    const spec = {
      argumentHint: "off | on | now",
      description:
        "Cache handoff: off, on, or now to continue from the handoff",
    };
    // A refused name must not stop the rest of session.start.
    try {
      config.command = (
        await $.command.register({...spec, name: "handoff"})
      ).command;
    } catch {
      try {
        config.command = (
          await $.command.register({...spec, name: "cache-handoff"})
        ).command;
      } catch (error) {
        $.ui.toast(
          `cache-handoff: could not register a slash command: ${errorText(error)}`,
        );
      }
    }
    await ensurePoller($);
    const now = await $.clock.now();
    await pruneStore($, now);
    const key = storeKey(await $.session.id());
    const stored = await readStored($, key);
    // A new conversation from a handoff, restarted before its first prompt.
    if (stored?.fromSessionId !== undefined) {
      await carryHandoff($, key, stored, stored.fromSessionId);
    } else if (stored !== undefined) {
      // A session resumed after Claude Code closed before its cache went cold.
      offerStored($, stored);
    } else if (config.coldAction !== "off") {
      // After the hook, so a slow Haiku call does not hold up the start and
      // /clear finds the session idle.
      $.clock.after(0, () => {
        void rebuildIfCold($, key).catch((error) =>
          $.ui.log(
            `cache-handoff: could not build a handoff: ${errorText(error)}`,
          ),
        );
      });
    }
    return next(e);
  });

  // A matcher, so the mod's name does not label every other command's output.
  on(
    "command.run",
    {command: ["handoff", "cache-handoff"]},
    async ($, e, next) =>
      e.command === config.command
        ? {text: await handoffCommand($, e.args)}
        : next(e),
  );

  // The first prompt the person sends in the new conversation opens with the
  // handoff, typed or relayed by a plugin as their own words (asUser, such as
  // a phone bridge); a notification or a peer's message does not take it.
  on("prompt.submit", async ($, e, next) => {
    const isPerson =
      e.origin.kind === "composer" ||
      (e.origin.kind === "plugin" && e.origin.asUser === true);
    if (idle.isWriting && !e.isMeta && isPerson)
      idle.isPromptedWhileWriting = true;
    // A slash command passes, so /handoff, /clear and /exit still work.
    if (
      isPerson &&
      !e.isMeta &&
      e.command === undefined &&
      idle.pendingHandoff === undefined
    ) {
      if (!idle.isRebuilding && (await isColdPrompt($))) await startRebuild($);
      const saved = idle.isRebuilding
        ? await saveMedia($, e.attachments ?? [])
        : [];
      // Checked again: a rebuild that ended meanwhile has sent the held prompts.
      if (idle.isRebuilding) {
        const isRelayed = e.origin.kind === "plugin";
        // Enter pressed again on the prompt the engine put back, edited or
        // not, replaces it and keeps its saved files.
        const replaced = idle.heldPrompts.filter(
          (p) => !p.isRelayed && !isRelayed && e.text.includes(p.text),
        );
        const isMediaLost = saved === undefined;
        const held = {
          files: saved?.length ? saved : replaced.flatMap((p) => p.files),
          isMediaLost,
          isRelayed,
          text: e.text,
        };
        idle.heldPrompts = [
          ...idle.heldPrompts.filter((p) => !replaced.includes(p)),
          held,
        ];
        if (!isRelayed)
          $.clock.after(0, () => {
            void takeOutOfBox($, held).catch((error) =>
              $.ui.log(
                `cache-handoff: could not empty the prompt box: ${errorText(error)}`,
              ),
            );
          });
        return {
          drop: isMediaLost ? HOLD_MEDIA_REASON : HOLD_REASON,
        };
      }
    }
    if (
      idle.pendingHandoff === undefined ||
      e.command !== undefined ||
      e.isMeta ||
      !isPerson
    ) {
      return next(e);
    }
    if (e.origin.kind === "composer" && isImageLost(e))
      return {drop: LOST_IMAGE_REASON};
    return next({...e, text: await withPendingHandoff($, e.text)});
  }).catch((_$, e, next) =>
    // While Haiku writes, a broken hook must not let the prompt in.
    !next.called && idle.isRebuilding ? {drop: HOLD_REASON} : next(e),
  );

  // Turns raised while the handoff forks are the mod's own, never the person's.
  on("turn.start", async ($, e, next) => {
    if (e.agentId === undefined && !idle.isWriting) {
      reportSilentGap($, await $.clock.now());
      idle.isInTurn = true;
      idle.turnStarts += 1;
      // The person is back in this conversation: its handoff is moot.
      if (idle.pendingHandoff === undefined)
        await $.store.delete(storeKey(await $.session.id()));
      if (idle.isNoticeShown) {
        idle.isNoticeShown = false;
        $.ui.status(undefined);
      }
    }
    return next(e);
  });

  on("turn.complete", async ($, e, next) => {
    if (e.agentId === undefined && !idle.isWriting) {
      idle.isInTurn = false;
      idle.lastTurnEndAt = await $.clock.now();
      idle.forkedAt = undefined;
      idle.isFinished = false;
      const tokens = (await $.session.usage()).context.tokens;
      // On the 5m tier the cache is cold long before a handoff could be
      // written, so the mod sits that gap out too.
      idle.skipReason = idle.isDisabled
        ? "/handoff off"
        : tokens === undefined
          ? "context size unknown"
          : tokens < MIN_CONTEXT_TOKENS
            ? `context ${Math.round(tokens / 1000)}k tokens, under 50k`
            : (await readTier($)) === "5m"
              ? "5 minute cache tier"
              : undefined;
      const isWatched = idle.skipReason === undefined;
      // A gap the mod sits out ends quietly, with no notice at cold either.
      idle.isColdHandled = !isWatched;
      idle.isArmed = isWatched;
      await ensurePoller($);
    }
    return next(e);
  });

  on("model.fork", async ($, e, next) => {
    const at = await $.clock.now();
    const result = await next(e);
    const reply = result.value;
    if (
      reply?.isAnswered &&
      reply.usage.cache_read_input_tokens >= MIN_CACHE_READ_TOKENS
    )
      idle.forkedAt = Math.max(idle.forkedAt ?? 0, at);
    return result;
  }).catch((_$, e, next) => next(e));

  // A /clear the person types opens an unrelated conversation: the old gap and
  // any handoff waiting for a first prompt end with it.
  on("session.end", (_$, e, next) => {
    if (e.reason === "clear" && e.sessionId !== idle.modClearedId) {
      endGap();
      idle.pendingHandoff = undefined;
      idle.pendingKey = undefined;
    }
    return next(e);
  }).catch((_$, e, next) => next(e));

  // A /compact on a cold cache would re-read the whole transcript at full price.
  // Hooked here, since cc-plugin-sec-default skips this plugin's session.compact.
  on("command.run", {command: "compact"}, async ($, e, next) => {
    if (idle.isRebuilding || (await isColdPrompt($))) {
      if (!idle.isRebuilding) await startRebuild($);
      return {text: COMPACT_SKIP_REASON};
    }
    // Before it runs: a prompt queued behind it can arrive ahead of its result.
    endGap();
    return next(e);
  }).catch((_$, e, next) => next(e));

  // A compaction a plugin or the engine ran has already paid to read the cold
  // transcript, so its gap needs no handoff.
  on("session.compact", async (_$, e, next) => {
    const result = await next(e);
    if (
      e.agentId === undefined &&
      e.trigger !== "precompute" &&
      result.messages !== undefined
    )
      endGap();
    return result;
  }).catch((_$, e, next) => next(e));

  on("classic.Stop", (_$, e, next) => {
    idle.transcriptPath = e.transcript_path;
    return next(e);
  }).catch((_$, e, next) => next(e));
};
