/**
 * Filesystem layout for pi-side Tempo tracking.
 *
 * Everything lives under pi's own config root rather than Claude Code's, so
 * the two integrations keep separate ledgers, state and worklogs. Only the
 * attention arbitration step (see docs/DESIGN.md) reads across both.
 */

import { homedir } from "node:os";
import { join } from "node:path";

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

/** Root of pi's tracking data. */
export function trackingRoot(env: Env = process.env, home: string = homedir()): string {
  return join(piConfigDir(env, home), TRACKING_DIR_NAME);
}

/**
 * Claude Code's tracking root.
 *
 * Read-only from pi's side, and only for arbitration and one-time credential
 * seeding: attention has to be resolved across both agents on one timeline,
 * otherwise each ledger could independently claim the same wall-clock
 * interval.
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
