/**
 * Syncable settings live in config.json; local credentials live in auth.json.
 * The combined runtime view is never persisted to the settings file.
 */

import { dirname, join } from "node:path";
import { readObject, splitConfig, withoutCredentials, writeObject } from "./store.ts";
import { isNeverAutologTicket } from "./tickets.ts";

export interface TempoAuth {
  tempo_api_token: string;
  jira_account_id: string;
}

export interface TempoConfig extends TempoSettings, TempoAuth {}

export interface TempoSettings {
  storage_directory?: string | null;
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
export function parseConfig(text: string, requireCredentials = true): TempoConfig | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const c = raw as Record<string, unknown>;
  if (requireCredentials && (typeof c.tempo_api_token !== "string" || !c.tempo_api_token)) return null;
  if (requireCredentials && (typeof c.jira_account_id !== "string" || !c.jira_account_id)) return null;

  const num = (value: unknown, fallback: number) =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;

  const config: TempoConfig = {
    tempo_api_token: typeof c.tempo_api_token === "string" ? c.tempo_api_token : "",
    jira_account_id: typeof c.jira_account_id === "string" ? c.jira_account_id : "",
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
  if (typeof c.storage_directory === "string" || c.storage_directory === null) config.storage_directory = c.storage_directory;
  // A config carrying the retired shared default is treated as having no
  // fallback at all, which is also what the Claude-side migration does.
  if (isPersonalFallback(c.fallback_ticket)) config.fallback_ticket = c.fallback_ticket;
  if (Array.isArray(c.bucket_projects)) {
    config.bucket_projects = c.bucket_projects.filter((p): p is string => typeof p === "string");
  }
  return config;
}

export function readSettings(file: string): TempoSettings {
  const parsed = parseConfig(JSON.stringify(withoutCredentials(readObject(file) ?? {})), false)!;
  const { tempo_api_token, jira_account_id, ...settings } = parsed;
  return settings;
}

export function writeSettings(file: string, config: TempoSettings): void {
  const { fallback_ticket, ...existing } = withoutCredentials(readObject(file) ?? {});
  writeObject(file, { ...existing, ...withoutCredentials({ ...config }) });
}

export function readConfig(file: string): TempoConfig | null {
  try {
    const settings = readObject(file);
    const auth = readObject(join(dirname(file), "auth.json"));
    return parseConfig(JSON.stringify({ ...settings, ...auth }));
  } catch {
    return null;
  }
}

/** Persist settings and credentials separately, using atomic owner-only writes. */
export function writeConfig(file: string, config: TempoConfig): void {
  splitConfig(file, { ...withoutCredentials(readObject(file) ?? {}), ...config });
}

/** Dry-run is a preference, independent of authentication. */
export function setDryRun(file: string, dryRun: boolean): TempoSettings {
  const config = readSettings(file);
  const updated: TempoSettings = { ...config, dry_run: dryRun };
  writeSettings(file, updated);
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
