/**
 * The settings model behind the config window.
 *
 * Most of what `/tempo` controls is state, not verbs: is tracking on, is it
 * posting, which ticket is this session booked to. Expressing that as
 * subcommands meant every answer had to be discovered before it could be
 * changed. A settings panel shows all of it at once and makes each value
 * directly switchable.
 *
 * Kept pure so the rows and the effect of changing one are testable without a
 * terminal; `src/index.ts` renders them with pi's SettingsList.
 */

import type { TempoConfig } from "./config.ts";

export const AUTOMATIC = "automatic";

export interface SettingsState {
  /** Capture disabled via the .disabled marker. */
  disabled: boolean;
  config: TempoConfig | null;
  /** Jira key in the current branch, if any. */
  branchTicket: string | null;
  /** Active per-session override, if any. */
  override: string | null;
  /** Effective root; shown even before Tempo credentials are configured. */
  storageDirectory?: string;
}

export interface SettingRow {
  id: string;
  label: string;
  currentValue: string;
  values: string[];
}

/**
 * Rows for the panel.
 *
 * The dry-run row is labelled after the thing it actually is. `dry_run` is the
 * config key, `/tempo dry-run` is the command, and the docs use the same term,
 * so inventing a different word here would only add a fourth name for one
 * concept. The header states what it does, which is a better answer to "two
 * on/off rows look alike" than relabelling one of them.
 */
export function buildSettings(state: SettingsState): SettingRow[] {
  const rows: SettingRow[] = [
    {
      id: "storage",
      label: "Storage directory",
      currentValue: state.storageDirectory ?? "Pi default",
      values: [state.storageDirectory ?? "Pi default", "Change…"],
    },
    {
      id: "fallback",
      label: "Fallback issue",
      currentValue: state.config?.fallback_ticket ?? "none",
      values: [state.config?.fallback_ticket ?? "none", "Change…"],
    },
    {
      id: "tracking",
      label: "Tracking",
      currentValue: state.disabled ? "off" : "on",
      values: ["on", "off"],
    },
    {
      id: "dry-run",
      label: "Dry run",
      currentValue: state.config?.dry_run ? "on" : "off",
      values: ["on", "off"],
    },
  ];

  // Only offer a concrete ticket when there is one to offer; a lone
  // "automatic" row would be a control that cannot control anything.
  const ticketValues = [AUTOMATIC];
  if (state.branchTicket) ticketValues.push(state.branchTicket);
  if (state.override && !ticketValues.includes(state.override)) ticketValues.push(state.override);
  if (ticketValues.length > 1) {
    rows.push({
      id: "ticket",
      label: "Session ticket",
      currentValue: state.override ?? AUTOMATIC,
      values: ticketValues,
    });
  }

  return rows;
}

/** Read-only context shown above the rows. */
export function describeSettings(state: SettingsState, trackedToday: string): string[] {
  const lines = [
    `Tracked today: ${trackedToday}`,
    "Dry run on = worklogs are computed but never sent to Tempo.",
  ];

  if (!state.config) {
    lines.push("Not configured — run /tempo setup to add a Tempo token.");
  } else {
    lines.push(`Fallback ticket: ${state.config.fallback_ticket ?? "none (untracked time is dropped)"}`);
  }
  lines.push(`Branch ticket: ${state.branchTicket ?? "none — this branch has no Jira key"}`);
  return lines;
}

export type SettingEffect =
  | { kind: "enable-tracking" }
  | { kind: "disable-tracking" }
  | { kind: "set-dry-run"; dryRun: boolean }
  | { kind: "set-override"; ticket: string | null }
  | { kind: "rejected"; reason: string };

/**
 * What changing a row should do.
 *
 * Returns an effect rather than performing it, so the decision is testable and
 * the IO stays in one place.
 */
export function settingEffect(id: string, value: string, state: SettingsState): SettingEffect {
  switch (id) {
    case "tracking":
      return value === "off" ? { kind: "disable-tracking" } : { kind: "enable-tracking" };

    case "dry-run":
      if (!state.config) {
        return { kind: "rejected", reason: "Not configured — run /tempo setup first." };
      }
      return { kind: "set-dry-run", dryRun: value === "on" };

    case "ticket":
      return { kind: "set-override", ticket: value === AUTOMATIC ? null : value };

    default:
      return { kind: "rejected", reason: `Unknown setting: ${id}` };
  }
}

/** Confirmation line for an applied effect. */
export function describeEffect(effect: SettingEffect): string {
  switch (effect.kind) {
    case "enable-tracking":
      return "Tracking enabled.";
    case "disable-tracking":
      return "Tracking disabled — no further events are recorded.";
    case "set-dry-run":
      return effect.dryRun
        ? "Dry run on — worklogs are computed but not sent to Tempo."
        : "Dry run off — worklogs will be sent to Tempo.";
    case "set-override":
      return effect.ticket
        ? `This session now books to ${effect.ticket}.`
        : "Override cleared — back to automatic detection.";
    case "rejected":
      return effect.reason;
  }
}
