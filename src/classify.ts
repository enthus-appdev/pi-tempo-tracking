/**
 * Pure classification of pi events into ledger events.
 *
 * Kept free of pi imports and filesystem access so the rules that decide what
 * counts as attention are directly testable. `src/index.ts` adapts pi's event
 * objects onto these inputs.
 *
 * Privacy invariant: nothing here copies prompt text, command text, tool
 * output or file contents into the returned event. Only a timestamp, session
 * id, kind, directory and an optional ticket key ever leave this module.
 */

import { isValidSid, type LedgerEvent } from "./ledger.ts";
import { SOURCE } from "./paths.ts";

const TICKET_RE = /\b([A-Z]+-\d+)\b/;

/**
 * Sandboxed automation (headless batch jobs, council runs) executes out of the
 * OS temp tree while interactive sessions run from a real working directory.
 * Capture records what it saw; the accounting layer applies this rule as a
 * second line of defence for events captured before headless flagging existed.
 */
const AUTOMATION_ROOTS = ["/tmp/", "/private/tmp/", "/var/folders/", "/private/var/folders/"];

export function isAutomationDir(dir: unknown): boolean {
  return typeof dir === "string" && AUTOMATION_ROOTS.some((root) => dir.startsWith(root));
}

/**
 * Commands that act on a specific ticket are evidence of working it.
 * `list` and `search` enumerate tickets without implying work on any of them,
 * so they are excluded; `view <KEY>` is included because it names the one
 * ticket the developer is looking at.
 */
const ATL_WORK_RE = /\batl(?:\s+--?[\w-]+(?:[=\s]+(?!-)\S+)?)*\s+(?:jira\s+)?issue\s+(?!list\b|search\b)\w/;
const GH_WORK_RE =
  /\bgh\s+(?:pr\s+(?:create|merge|review|comment|close|ready)|issue\s+(?:create|comment|close)|workflow\s+run)\b/;

export function ticketHintFromCommand(command: unknown): string | undefined {
  if (typeof command !== "string") return undefined;
  if (!ATL_WORK_RE.test(command) && !GH_WORK_RE.test(command)) return undefined;
  const match = command.match(TICKET_RE);
  return match ? match[1] : undefined;
}

/** A leading `cd` retargets the directory the rest of the command acts on. */
const CD_RE = /\bcd\s+["']?(~?\/[^\s"';&|]+)/;

export function dirFromCommand(command: unknown, fallback: string): string {
  if (typeof command !== "string") return fallback;
  const match = command.match(CD_RE);
  return match ? match[1] : fallback;
}

/** Strip the filename, leaving the directory that carries branch evidence. */
export function dirFromFilePath(filePath: string): string {
  const stripped = filePath.replace(/\/[^/]*$/, "");
  return stripped || "/";
}

/** pi uses `path`; Claude Code used `file_path`. Accept either. */
function filePathOf(input: Record<string, unknown> | undefined): string | undefined {
  const candidate = input?.file_path ?? input?.path;
  return typeof candidate === "string" && candidate ? candidate : undefined;
}

function isAskUserQuestion(toolName: string): boolean {
  const normalized = toolName.toLowerCase().replace(/[^a-z]/g, "");
  return normalized === "askuserquestion";
}

function isBash(toolName: string): boolean {
  return toolName.toLowerCase() === "bash";
}

export interface PromptEventInput {
  sid: string;
  cwd: string;
  now: number;
  /** True only for a human typing in an interactive TUI session. */
  interactive: boolean;
}

/**
 * A submitted prompt. This is the primary attention signal.
 *
 * Headless runs (`-p`, JSON, RPC, extension-generated turns) fire the same
 * lifecycle as a human, so they are flagged at capture time: the entrypoint is
 * invisible to the reconciler later.
 */
export function classifyPrompt(input: PromptEventInput): LedgerEvent | null {
  if (!isValidSid(input.sid)) return null;
  const event: LedgerEvent = {
    ts: input.now,
    sid: input.sid,
    source: SOURCE,
    kind: "prompt",
    dir: input.cwd,
  };
  if (!input.interactive) event.hl = true;
  return event;
}

export interface SessionStartInput {
  sid: string;
  cwd: string;
  now: number;
}

/**
 * Session start carries directory evidence but is never attention: opening a
 * session is not the same as working in it.
 */
export function classifySessionStart(input: SessionStartInput): LedgerEvent | null {
  if (!isValidSid(input.sid)) return null;
  return {
    ts: input.now,
    sid: input.sid,
    source: SOURCE,
    kind: "session-start",
    dir: input.cwd,
  };
}

export interface ToolResultInput {
  sid: string;
  toolName: string;
  input?: Record<string, unknown>;
  cwd: string;
  now: number;
  isError?: boolean;
  interactive: boolean;
}

/**
 * A completed tool call.
 *
 * Answering a question is the only tool outcome that proves a human was
 * present, so it is the only one that yields attention. Every other tool is
 * recorded as evidence: it can tell us which ticket is being worked, but it
 * never creates or extends time.
 *
 * Failed results are ignored, matching the existing capture contract.
 */
export function classifyToolResult(input: ToolResultInput): LedgerEvent | null {
  if (!isValidSid(input.sid)) return null;
  if (input.isError) return null;

  if (isAskUserQuestion(input.toolName)) {
    const answer: LedgerEvent = {
      ts: input.now,
      sid: input.sid,
      source: SOURCE,
      kind: "answer",
      dir: input.cwd,
    };
    if (!input.interactive) answer.hl = true;
    return answer;
  }

  const filePath = filePathOf(input.input);
  let dir = filePath ? dirFromFilePath(filePath) : input.cwd;
  let ticketHint: string | undefined;

  if (isBash(input.toolName)) {
    const command = input.input?.command;
    dir = dirFromCommand(command, dir);
    ticketHint = ticketHintFromCommand(command);
  }

  const event: LedgerEvent = {
    ts: input.now,
    sid: input.sid,
    source: SOURCE,
    kind: "tool",
    dir,
  };
  if (ticketHint) event.ticketHint = ticketHint;
  return event;
}

export interface UserBashInput {
  sid: string;
  command: string;
  cwd: string;
  now: number;
}

/**
 * A `!` command the developer typed. Unlike an agent tool call this is a
 * direct human interaction, so it counts as attention.
 */
export function classifyUserBash(input: UserBashInput): LedgerEvent | null {
  if (!isValidSid(input.sid)) return null;
  const event: LedgerEvent = {
    ts: input.now,
    sid: input.sid,
    source: SOURCE,
    kind: "prompt",
    dir: dirFromCommand(input.command, input.cwd),
  };
  const ticketHint = ticketHintFromCommand(input.command);
  if (ticketHint) event.ticketHint = ticketHint;
  return event;
}

export interface OverrideInput {
  sid: string;
  ticket: string | null;
  now: number;
}

const TICKET_KEY_RE = /^[A-Z]+-\d+$/;

/** `/tempo ticket NX-1234` and `/tempo clear`. A null ticket clears. */
export function classifyOverride(input: OverrideInput): LedgerEvent | null {
  if (!isValidSid(input.sid)) return null;
  if (input.ticket !== null && !TICKET_KEY_RE.test(input.ticket)) return null;
  return {
    ts: input.now,
    sid: input.sid,
    source: SOURCE,
    kind: "override",
    ticket: input.ticket,
  };
}
