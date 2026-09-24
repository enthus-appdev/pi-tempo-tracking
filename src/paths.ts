/**
 * Filesystem layout for pi-side Tempo tracking.
 *
 * Defaults to pi's config root. A persisted storage setting can select a
 * different tracking root for config, ledgers, state and the disabled marker.
 */

import { homedir } from "node:os";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { isAbsolute, join } from "node:path";

type Env = Record<string, string | undefined>;

/** Directory name holding tracking data inside a config root. */
export const TRACKING_DIR_NAME = "tempo-tracking";

/** Source identifier written into every event this extension appends. */
export const SOURCE = "pi";

/**
 * Pi's global config root.
 *
 * Pi resolves its config directory from `PI_CODING_AGENT_DIR`, falling back to
 * `~/.pi/agent`. Tracking must honour the same override, otherwise a developer
 * running pi with a custom root would silently split their ledger across two
 * locations and under-report time from one of them.
 */
export function piConfigDir(env: Env = process.env, home: string = homedir()): string {
  const override = env.PI_CODING_AGENT_DIR?.trim();
  return override ? override : join(home, ".pi", "agent");
}

/** Stable home of the storage selector, independent of the selected directory. */
export function defaultTrackingRoot(env: Env = process.env, home: string = homedir()): string {
  return join(piConfigDir(env, home), TRACKING_DIR_NAME);
}

/** Resolve a directory without depending on the current session's cwd. */
function storagePath(value: string, home: string): string {
  const custom = value.trim();
  if (custom === "~") return home;
  if (custom.startsWith("~/")) return join(home, custom.slice(2));
  if (!isAbsolute(custom)) throw new Error("Storage directory must be an absolute path or start with ~/");
  return custom;
}

/** Read the persistent selection; missing or blank means Pi's default. */
export function trackingRoot(env: Env = process.env, home: string = homedir()): string {
  const root = defaultTrackingRoot(env, home);
  let text: string;
  try {
    text = readFileSync(join(root, "storage.json"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return root;
    throw error;
  }
  const value = JSON.parse(text).storage_directory;
  if (value == null || value === "") return root;
  if (typeof value !== "string") throw new Error("Invalid storage directory setting");
  return value.trim() ? storagePath(value, home) : root;
}

/** Persist the selection separately so it works before credentials are configured. */
export function setStorageDirectory(value: string, env: Env = process.env, home: string = homedir()): string {
  const root = defaultTrackingRoot(env, home);
  const selected = value.trim() ? storagePath(value, home) : root;
  mkdirSync(root, { recursive: true });
  const file = join(root, "storage.json");
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify({ storage_directory: selected === root ? null : selected })}\n`, { mode: 0o600 });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
  return selected;
}

/**
 * Claude Code's tracking root.
 *
 * Used only for explicit one-time credential seeding. Ledger reads and writes
 * use trackingRoot; there is no automatic upstream storage fallback.
 *
 * Honours CLAUDE_CONFIG_DIR the way Claude Code itself does, so a relocated
 * Claude config is still found.
 */
export function claudeTrackingRoot(env: Env = process.env, home: string = homedir()): string {
  const override = env.CLAUDE_CONFIG_DIR?.trim();
  return join(override || join(home, ".claude"), TRACKING_DIR_NAME);
}

export function ledgerDir(root: string): string {
  return join(root, "ledger");
}

export function ledgerFile(root: string, day: string): string {
  return join(ledgerDir(root), `${day}.jsonl`);
}

export function stateDir(root: string): string {
  return join(root, "state");
}

export function configFile(root: string): string {
  return join(root, "config.json");
}

export function logFile(root: string): string {
  return join(root, "tempo.log");
}

/** Presence of this marker disables capture entirely (`/tempo off`). */
export function disabledMarker(root: string): string {
  return join(root, ".disabled");
}

/**
 * Local calendar day for a timestamp.
 *
 * Deliberately local rather than UTC: a worklog belongs to the day the
 * developer experienced, and Tempo's startDate is a local calendar date.
 */
export function localDay(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
