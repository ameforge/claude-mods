// Same bytes in cache-handoff and rename-jira-stamp; pnpm test checks it.

// The engine reached through closures, since $ cannot cross a module import.
export type TranscriptIo = {
  log: (text: string) => unknown;
  path: string;
  read: (path: string) => Promise<unknown>;
  rename: () => Promise<unknown>;
  run: (argv: readonly string[]) => Promise<{exitCode: number; stdout: string}>;
};

export const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export const pad = (n: number) => String(n).padStart(2, "0");

// The transcript rows that match `pattern`. rg reads a transcript of any size
// on Windows, macOS and Linux alike; without rg on PATH the whole file is
// read, which $.fs.read refuses past 4 MiB.
const transcriptRows = async (io: TranscriptIo, pattern: string) => {
  try {
    const found = await io.run([
      "rg",
      "--no-config",
      "-e",
      pattern,
      "--",
      io.path,
    ]);
    if (found.exitCode <= 1) return found.stdout.split("\n");
  } catch {
    // no rg on PATH
  }
  const match = new RegExp(pattern);
  try {
    return String(await io.read(io.path))
      .split("\n")
      .filter((row) => match.test(row));
  } catch {
    return [];
  }
};

// The names /rename gave this session, oldest first; /rename writes each to
// the transcript as a custom-title row, anywhere in the file.
const sessionTitles = async (io: TranscriptIo) => {
  const titles: string[] = [];
  for (const row of await transcriptRows(io, '"type":"custom-title"')) {
    try {
      const title = JSON.parse(row).customTitle;
      if (typeof title === "string" && title.trim() !== "") {
        titles.push(title.trim());
      }
    } catch {
      // not a row
    }
  }
  return titles;
};

// Appended to the title: YYYYMMDD_HHMMSS, no spaces.
const titleStamp = (ms: number) => {
  const at = new Date(ms);
  const date = `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}`;
  return `${date}_${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}`;
};

// The title without stamps appended earlier, in this format or cache-handoff
// 0.4.0's "_YYYY-MM-DD HH:MM", so a title stamped again gets one fresh stamp
// instead of a growing chain.
const TRAILING_STAMP = /(?:_\d{8}_\d{6}|[_ ]\d{4}-\d{2}-\d{2} \d{2}:\d{2})$/;

const baseTitle = (title: string) => {
  let base = title;
  while (TRAILING_STAMP.test(base)) base = base.replace(TRAILING_STAMP, "");
  return base;
};

export const stampedTitle = (title: string, ms: number) =>
  `${baseTitle(title)}_${titleStamp(ms)}`;

// Upper-case KEY-123 shapes that are standards, licences or placeholders in
// docs and test fixtures, not Jira tickets.
const NOT_TICKET = /^(?:ABC|AGPL|CVE|GPL|HTTP|ISO|LGPL|PROJ|RFC|SHA|TLS|UTF)-/;

// rg prefilter; KEY below decides. rg's default engine has no lookaround.
const KEY_ROW = "[A-Z][A-Z0-9]+-[1-9]";

// A Jira number never starts with 0, so a test case id like AP-03 is not one.
// A key inside a longer word is not one either: a nonce like 62T8-2Tj, a voice
// like vi_VN-25hours, the regex text a-zA-Z0-9 or a stamped KEY-1_20261216_.
const KEY = /(?<![A-Za-z0-9_-])[A-Z][A-Z0-9]+-[1-9][0-9]*(?![A-Za-z0-9_])/g;

// A ticket mentioned fewer times than this is a passing mention.
const MIN_MENTIONS = 3;

// Every string in a message, so a key at a line start is not glued to the
// "n" of an escaped newline.
const messageText = (value: unknown): string =>
  typeof value === "string"
    ? value
    : typeof value === "object" && value !== null
      ? Object.values(value).map(messageText).join("\n")
      : "";

// The message of a transcript row that is the conversation itself: prompts,
// replies and tool results. Injected rows (CLAUDE.md attachments, request
// blobs, meta reminders, /rename echoes) are skipped, so an example key in the
// user's instructions or an earlier stamp does not name the ticket. Only the
// message counts: every row repeats metadata such as the git branch, which
// would otherwise outvote the ticket the conversation is about.
const conversationText = (row: string) => {
  try {
    const entry = JSON.parse(row);
    return (entry.type === "user" || entry.type === "assistant") &&
      entry.isMeta !== true
      ? messageText(entry.message)
      : undefined;
  } catch {
    return undefined;
  }
};

// How often the conversation names each Jira key, in first-seen order.
// shortcut: any other upper-case KEY-123 counts too, extend NOT_TICKET if one wins.
const ticketCounts = async (io: TranscriptIo) => {
  const counts = new Map<string, number>();
  for (const row of await transcriptRows(io, KEY_ROW)) {
    const text = conversationText(row);
    if (text === undefined) continue;
    for (const [key] of text.matchAll(KEY)) {
      if (!NOT_TICKET.test(key)) counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return counts;
};

// The key named most, the first seen on a tie, if named often enough.
const mostNamed = (counts: Map<string, number>) => {
  let ticket: string | undefined;
  let most = MIN_MENTIONS - 1;
  for (const [key, count] of counts) {
    if (count > most) {
      ticket = key;
      most = count;
    }
  }
  return ticket;
};

const NO_TICKET = "NONE";

// The "Ticket: KEY" or "Ticket: none" line a handoff note opens with, markup
// around it allowed.
const noteTicket = (note: string | undefined) =>
  note
    ?.match(/^[\s*_`#>-]*Ticket[\s*_`]*:[\s*_`]*([A-Za-z0-9-]+)/im)?.[1]
    ?.toUpperCase();

// A carried name shaped like a key must still be one the conversation names,
// so a junk key such as Z0-9 or SAA-03 is not passed down every handoff.
const isCarried = (title: string, counts: Map<string, number>) => {
  const base = baseTitle(title);
  return !/^[A-Z][A-Z0-9]*-\d+$/.test(base) || (counts.get(base) ?? 0) > 0;
};

// The name to stamp: the last name typed with /rename, which carries no stamp,
// else the ticket the handoff note names, else the ticket the conversation
// names most (none when the note says none), else the session's stamped name;
// /rename with no name lets Claude Code pick one when it has none of these.
// shortcut: a name Claude Code picked looks typed too, so it also beats a later ticket.
export const nameSession = async (io: TranscriptIo, note?: string) => {
  const titles = await sessionTitles(io);
  const typed = titles.findLast((title) => baseTitle(title) === title);
  if (typed !== undefined) return typed;
  const counts = await ticketCounts(io).catch(() => new Map<string, number>());
  const noted = noteTicket(note);
  if (noted !== undefined && (counts.get(noted) ?? 0) > 0) return noted;
  const ticket = noted === NO_TICKET ? undefined : mostNamed(counts);
  if (ticket !== undefined) return ticket;
  const last = titles.at(-1);
  if (last !== undefined && isCarried(last, counts)) return last;
  try {
    await io.rename();
    return (await sessionTitles(io)).at(-1);
  } catch (error) {
    io.log(`could not name the conversation: ${errorText(error)}`);
    return undefined;
  }
};
