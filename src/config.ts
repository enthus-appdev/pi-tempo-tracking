/**
 * Tracking configuration and credentials.
 *
 * pi keeps its own config file rather than reading Claude Code's, so the two
 * integrations can be rotated, dry-run or disabled independently. The token
 * may be *seeded* from Claude's config as a convenience, but from then on the
 * two files are unrelated.
 *
 * The file holds a bearer token, so it is written atomically with mode 0600
 * and never rendered without redaction.
 */

import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { isNeverAutologTicket } from "./tickets.ts";

export interface TempoConfig {
  tempo_api_token: string;
  jira_account_id: string;
  min_duration_seconds: number;
  round_to_minutes: number;
  bridge_minutes: number;
  tail_minutes: number;
  description_prefix: string;
  /** Personal collector for work that resolves to no ticket. Optional. */
  fallback_ticket?: string;
  /** While true nothing is posted; the computed plan is written instead. */
  dry_run?: boolean;
  /** Opt-in Zeit-Bucket auto-fill. Absent means off. */
  bucket_projects?: string[];
}

const TICKET_RE = /^[A-Z]+-\d+$/;

/**
 * The fallback the shared Claude setup once shipped. Booking untracked work
 * here is the org-wide misattribution the personal-fallback rule removed, so
 * it is never accepted — not even when seeding from an older config.
 */
export const SHARED_FALLBACK_TICKET = "NX-15045";

export function isPersonalFallback(ticket: unknown): ticket is string {
  return typeof ticket === "string" && TICKET_RE.test(ticket) && ticket !== SHARED_FALLBACK_TICKET && !isNeverAutologTicket(ticket);
}

/**
 * pi-side defaults.
 *
 * `round_to_minutes` is 1 rather than Claude's 5: pi and Claude post separate
 * worklogs, so a 5-minute increment applied to each would inflate a day spent
 * switching between them.
 *
 * `dry_run` defaults to false. An extension that silently does not do the
 * thing it was installed for is surprising, and inspecting a day no longer
 * requires a persistent mode now that `/tempo plan` previews on demand. The
 * flag remains available for anyone rolling this out who wants a quiet first
 * few days.
 */
export const PI_DEFAULTS = {
  min_duration_seconds: 300,
  round_to_minutes: 1,
  bridge_minutes: 15,
  tail_minutes: 5,
  description_prefix: "Pi",
  dry_run: false,
} as const;

export interface BuildConfigInput {
  token: string;
  accountId: string;
  fallbackTicket?: string;
  dryRun?: boolean;
}

/**
 * Assemble a config. A fallback ticket is included only when it is a valid
 * personal key; anything else is dropped so unresolved work stays untracked
 * rather than landing on someone else's ticket.
 */
export function buildConfig(input: BuildConfigInput): TempoConfig | null {
  const token = input.token?.trim();
  const accountId = input.accountId?.trim();
  if (!token || !accountId) return null;

  const config: TempoConfig = {
    tempo_api_token: token,
    jira_account_id: accountId,
    ...PI_DEFAULTS,
    dry_run: input.dryRun ?? PI_DEFAULTS.dry_run,
  };
  if (isPersonalFallback(input.fallbackTicket)) {
    config.fallback_ticket = input.fallbackTicket;
  }
  return config;
}

/** Parse and validate a config file's contents. */
export function parseConfig(text: string): TempoConfig | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const c = raw as Record<string, unknown>;
  if (typeof c.tempo_api_token !== "string" || !c.tempo_api_token) return null;
  if (typeof c.jira_account_id !== "string" || !c.jira_account_id) return null;

  const num = (value: unknown, fallback: number) =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;

  const config: TempoConfig = {
    tempo_api_token: c.tempo_api_token,
    jira_account_id: c.jira_account_id,
    min_duration_seconds: num(c.min_duration_seconds, PI_DEFAULTS.min_duration_seconds),
    round_to_minutes: num(c.round_to_minutes, PI_DEFAULTS.round_to_minutes) || PI_DEFAULTS.round_to_minutes,
    bridge_minutes: num(c.bridge_minutes, PI_DEFAULTS.bridge_minutes),
    tail_minutes: num(c.tail_minutes, PI_DEFAULTS.tail_minutes),
    description_prefix:
      typeof c.description_prefix === "string" && c.description_prefix
        ? c.description_prefix
        : PI_DEFAULTS.description_prefix,
    dry_run: c.dry_run === true,
  };
  // A config carrying the retired shared default is treated as having no
  // fallback at all, which is also what the Claude-side migration does.
  if (isPersonalFallback(c.fallback_ticket)) config.fallback_ticket = c.fallback_ticket;
  if (Array.isArray(c.bucket_projects)) {
    config.bucket_projects = c.bucket_projects.filter((p): p is string => typeof p === "string");
  }
  return config;
}

export function readConfig(file: string): TempoConfig | null {
  try {
    return parseConfig(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/**
 * Write atomically at 0600.
 *
 * tmp-write-then-rename keeps the file all-or-nothing: a crash mid-write would
 * otherwise leave a truncated config that parses as "not set up" and silently
 * stops tracking. The mode is set on the temp file *and* re-applied after the
 * rename so the token is never briefly world-readable.
 */
export function writeConfig(file: string, config: TempoConfig): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
  chmodSync(file, 0o600);
}

/**
 * Flip the dry-run gate on an existing config.
 *
 * Returns the updated config, or null when there is nothing configured yet —
 * there is no sensible way to "go live" without credentials.
 */
export function setDryRun(file: string, dryRun: boolean): TempoConfig | null {
  const config = readConfig(file);
  if (!config) return null;
  const updated: TempoConfig = { ...config, dry_run: dryRun };
  writeConfig(file, updated);
  return updated;
}

/**
 * Credentials worth seeding from an existing Claude Code config.
 *
 * Only the identity travels: the token and account id are properties of the
 * developer, while timing, rounding, description and dry-run are pi's own.
 * The fallback is carried over because it is the same person's collector,
 * unless it is the retired shared default.
 */
export interface SeedCandidate {
  token: string;
  accountId: string;
  fallbackTicket?: string;
}

export function seedFromConfig(other: TempoConfig | null): SeedCandidate | null {
  if (!other?.tempo_api_token || !other?.jira_account_id) return null;
  const seed: SeedCandidate = {
    token: other.tempo_api_token,
    accountId: other.jira_account_id,
  };
  if (isPersonalFallback(other.fallback_ticket)) seed.fallbackTicket = other.fallback_ticket;
  return seed;
}

/** Safe-to-display view. The token never appears, not even partially. */
export function redactConfig(config: TempoConfig): Record<string, unknown> {
  const { tempo_api_token, ...rest } = config;
  return { ...rest, tempo_api_token: `<set, ${tempo_api_token.length} chars>` };
}

export type VerifyResult = "valid" | "unauthorized" | "unreachable";

/**
 * Check a token against Tempo.
 *
 * Distinguishes "rejected" from "could not ask": a network failure must not be
 * reported as a bad token, or a developer will rotate a perfectly good
 * credential while offline. `fetchImpl` is injectable so tests never hit the
 * network.
 */
export async function verifyTempoToken(
  token: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 5000,
): Promise<VerifyResult> {
  try {
    const res = await fetchImpl("https://api.tempo.io/4/worklogs?limit=1", {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 200) return "valid";
    if (res.status === 401 || res.status === 403) return "unauthorized";
    return "unreachable";
  } catch {
    return "unreachable";
  }
}
