/**
 * pi extension entry point.
 *
 * Deliberately thin: every rule lives in the pure modules next to this file,
 * which are unit tested without a pi session. This file only adapts pi's
 * event objects onto those inputs and performs the append.
 *
 * Every handler is fail-open. Capture runs inside pi's own lifecycle, so an
 * exception here would surface to the developer as a broken prompt or tool
 * call. Losing a ledger line is always preferable.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";

import {
  classifyOverride,
  classifyPrompt,
  classifySessionStart,
  classifyToolResult,
  classifyUserBash,
} from "./classify.ts";
import { completeArguments, VERBS } from "./completions.ts";
import {
  buildConfig,
  isPersonalFallback,
  readConfig,
  readSettings,
  writeSettings,
  seedFromConfig,
  setDryRun,
  verifyTempoToken,
  writeConfig,
} from "./config.ts";
import { branchTicket } from "./git.ts";
import { createFooterReader, type FooterSnapshot } from "./footer-reader.ts";
import { createStatusRefresh } from "./status-refresh.ts";
import { buildPreview, renderPreview } from "./preview.ts";
import { tempoTicketFile } from "./ticketfile.ts";
import { appendEvent, piSessionId, readLedger, type LedgerEvent } from "./ledger.ts";
import {
  claudeTrackingRoot,
  configFile,
  settingsFile,
  disabledMarker,
  defaultTrackingRoot,
  setStorageDirectory,
  ledgerFile,
  localDay,
  piConfigDir,
  trackingRoot,
} from "./paths.ts";
import {
  buildSettings,
  describeEffect,
  describeSettings,
  settingEffect,
  type SettingsState,
} from "./settings.ts";
import { renderStatus } from "./status.ts";
import {
  attentionWindows,
  dropHeadlessAttention,
  formatDuration,
  secondsPerSession,
  sessionEvidence,
  sessionKey,
} from "./timeline.ts";

const nowSeconds = () => Math.floor(Date.now() / 1000);

function isDisabled(): boolean {
  try {
    settingsFile();
    return existsSync(disabledMarker(defaultTrackingRoot()));
  } catch {
    return false;
  }
}

/** Append one classified event, unless tracking is switched off. */
function persistRecord(event: LedgerEvent | null): void {
  if (!event) return;
  try {
    if (isDisabled()) return;
    if (process.env.TEMPO_HEADLESS === "1" && (event.kind === "prompt" || event.kind === "answer")) {
      event = { ...event, hl: true };
    }
    appendEvent(ledgerFile(trackingRoot(), localDay(new Date())), event);
  } catch {
    // Never propagate into a pi handler.
  }
}

/** Run a handler body without ever throwing back into pi. */
function safely(body: () => void): void {
  try {
    body();
  } catch {
    // Intentionally silent: a tracking failure must not interrupt work.
  }
}

function sessionIdOf(ctx: { sessionManager?: { getSessionId?: () => string | undefined } }): string | null {
  try {
    return piSessionId(ctx.sessionManager?.getSessionId?.());
  } catch {
    return null;
  }
}

/** Read only the selected storage. Explicitly shared upstream ledgers retain their sources. */
export function todaysEvents(day: string): LedgerEvent[] {
  return readLedger(ledgerFile(trackingRoot(), day), "pi");
}

const TICKET_KEY_RE = /^[A-Z]+-\d+$/;

/**
 * Argument completion receives only the prefix, with no context, so the
 * working directory is remembered from the events that do carry one.
 */
let currentCwd = process.cwd();

// Completion fires per keystroke; shelling out to git every time would make
// typing feel sticky, so the branch lookup is cached briefly.
const TICKET_CACHE_MS = 10_000;
let ticketCache: { cwd: string; ticket: string | null; at: number } | null = null;

function cachedBranchTicket(cwd: string): string | null {
  const now = Date.now();
  if (ticketCache && ticketCache.cwd === cwd && now - ticketCache.at < TICKET_CACHE_MS) {
    return ticketCache.ticket;
  }
  const ticket = branchTicket(cwd);
  ticketCache = { cwd, ticket, at: now };
  return ticket;
}

/**
 * Contextual ticket suggestions.
 *
 * The current branch's key only. The fallback is deliberately NOT offered:
 * it is the catch-all that unresolved time lands on anyway, so suggesting it
 * as an override both adds nothing and invites booking real work to the
 * miscellaneous bucket.
 */
export function ticketSuggestions(cwd: string): string[] {
  try {
    const branch = cachedBranchTicket(cwd);
    return branch ? [branch] : [];
  } catch {
    // Suggestions are a convenience; never fail the editor over them.
    return [];
  }
}

/**
 * Ask which action to run.
 *
 * Argument completion alone is not a reliable way to discover subcommands: pi
 * cancels the popup as soon as a completion is accepted and inserts no
 * trailing space, so choosing a verb hides whatever it takes next. Running the
 * command therefore has to reveal its own options. Completion stays as the
 * fast path for anyone who already knows them.
 *
 * Uses plain `select` rather than a custom SelectList component so this keeps
 * working outside the TUI and pulls in no TUI dependencies; the description
 * rides along in the label.
 */
async function chooseVerb(ctx: {
  ui: { select: (title: string, options: string[]) => Promise<string | undefined> };
}): Promise<string | undefined> {
  const labels = VERBS.map((verb) => `${verb.value} — ${verb.description}`);
  const chosen = await ctx.ui.select("Tempo time tracking", labels);
  if (!chosen) return undefined;
  return VERBS.find((verb) => `${verb.value} — ${verb.description}` === chosen)?.value;
}

/** The override in force for this session today, if any. */
function currentOverride(sid: string | null, day: string): string | null {
  if (!sid) return null;
  try {
    const events = readLedger(ledgerFile(trackingRoot(), day), "pi");
    return sessionEvidence(events).get(sessionKey("pi", sid))?.override ?? null;
  } catch {
    return null;
  }
}

/** Attention recorded for pi today, for the panel header. */
function trackedToday(day: string): string {
  try {
    const counted = dropHeadlessAttention(todaysEvents(day));
    const seconds = secondsPerSession(attentionWindows(counted))
      .filter((s) => s.source === "pi")
      .reduce((total, s) => total + s.seconds, 0);
    return formatDuration(seconds);
  } catch {
    return "unknown";
  }
}

export default function (pi: ExtensionAPI) {
  let statusContext: ExtensionContext | undefined;
  let statusTimer: ReturnType<typeof setInterval> | undefined;
  const reader = createFooterReader();
  type StatusSnapshot = FooterSnapshot & { context: ExtensionContext };
  const status = createStatusRefresh<StatusSnapshot>(reader.read,
    (input, text) => input.context.ui.setStatus("tempo", text));
  const statusSnapshot = (): StatusSnapshot | undefined => {
    const ctx = statusContext;
    if (!ctx || ctx.mode !== "tui" || !ctx.hasUI) return;
    return {
      context: ctx, sessionId: sessionIdOf(ctx), cwd: ctx.cwd,
      configDir: piConfigDir(), headless: process.env.TEMPO_HEADLESS === "1",
    };
  };
  const refreshStatus = () => {
    const input = statusSnapshot();
    if (input) status.request(input);
  };
  const record = (event: LedgerEvent | null) => {
    persistRecord(event);
    refreshStatus();
  };
  pi.on("session_shutdown", async () => {
    if (statusTimer) clearInterval(statusTimer);
    statusTimer = undefined;
    const stopped = status.stop();
    if (statusContext?.mode === "tui") safely(() => statusContext?.ui.setStatus("tempo", undefined));
    statusContext = undefined;
    await stopped;
  });
  // Whether the turn about to start came from a human typing in the TUI.
  // `input` knows the origin; `before_agent_start` is where a prompt is
  // recorded. Headless runs (-p, JSON, RPC, extension-injected messages) fire
  // the same lifecycle as a person, and the entrypoint is invisible to the
  // reconciler later, so it must be captured here.
  let promptWasInteractive = false;

  pi.on("session_start", (_event, ctx) => {
    statusContext = ctx;
    if (statusTimer) clearInterval(statusTimer);
    statusTimer = undefined;
    if (ctx.mode === "tui" && ctx.hasUI) {
      statusTimer = setInterval(refreshStatus, 30_000);
      statusTimer.unref();
    }
    safely(() => {
      if (ctx.cwd) currentCwd = ctx.cwd;
      const sid = sessionIdOf(ctx);
      if (!sid) return;
      persistRecord(classifySessionStart({ sid, cwd: ctx.cwd, now: nowSeconds() }));
    });
    refreshStatus();
  });

  pi.on("input", (event) => {
    // Observation only. Returning a value here would join the transform chain
    // and could interfere with other extensions.
    safely(() => {
      promptWasInteractive = event.source === "interactive";
    });
  });

  pi.on("before_agent_start", (_event, ctx) => {
    safely(() => {
      const sid = sessionIdOf(ctx);
      // Consume the flag: a turn that starts without a fresh user input is
      // not human attention.
      const interactive = promptWasInteractive && ctx.mode === "tui";
      promptWasInteractive = false;
      if (!sid) return;
      record(classifyPrompt({ sid, cwd: ctx.cwd, now: nowSeconds(), interactive }));
    });
  });

  pi.on("tool_result", (event, ctx) => {
    safely(() => {
      const sid = sessionIdOf(ctx);
      if (!sid) return;
      record(
        classifyToolResult({
          sid,
          toolName: event.toolName,
          input: event.input as Record<string, unknown> | undefined,
          cwd: ctx.cwd,
          now: nowSeconds(),
          isError: event.isError,
          interactive: ctx.mode === "tui",
        }),
      );
    });
  });

  pi.on("user_bash", (event, ctx) => {
    // Must return nothing: a returned value would replace pi's bash backend.
    safely(() => {
      const sid = sessionIdOf(ctx);
      if (!sid) return;
      record(
        classifyUserBash({
          sid,
          command: event.command,
          cwd: event.cwd ?? ctx.cwd,
          now: nowSeconds(),
        }),
      );
    });
  });

  pi.registerCommand("tempo", {
    description: "Tempo time tracking — status, setup, per-session ticket override, enable/disable",
    // Without this the subcommands are undiscoverable: extension commands
    // cannot declare an argumentHint, so nothing would hint at what /tempo
    // accepts.
    getArgumentCompletions: async (prefix: string) => {
      try {
        const branch = await reader.branchTicket(currentCwd);
        return completeArguments(prefix, branch ? [branch] : []);
      } catch {
        return completeArguments(prefix);
      }
    },
    handler: async (args: string, ctx) => {
      statusContext = ctx;
      const notify = (message: string, level: "info" | "error" = "info") => {
        if (ctx.hasUI) ctx.ui.notify(message, level);
      };

      try {
        const parts = (args ?? "").trim().split(/\s+/).filter(Boolean);
        let [verb] = parts;
        const rest = parts.slice(1);

        let root = trackingRoot();
        const changeStorage = async () => {
          if (!ctx.hasUI) {
            notify("Changing storage needs an interactive dialog.", "error");
            return;
          }
          const value = await ctx.ui.input(
            "Storage directory — leave blank for Pi default",
            `Current: ${trackingRoot()} | Default: ${defaultTrackingRoot()}`,
          );
          if (value === undefined) return;
          try {
            root = setStorageDirectory(value);
            refreshStatus();
            notify(`Storage directory: ${root}. Tracking data now uses this directory; configuration and credentials stay in Pi's default directory. Existing data was not moved.`);
          } catch (error) {
            notify(error instanceof Error ? error.message : "Could not save storage directory.", "error");
          }
        };
        const changeFallback = async () => {
          if (!ctx.hasUI) {
            notify("Changing the fallback issue needs an interactive dialog.", "error");
            return;
          }
          const file = settingsFile();
          const config = readSettings(file);
          const value = await ctx.ui.input(
            "Fallback issue — leave blank to clear",
            `Current: ${config.fallback_ticket ?? "none"} | Personal Jira key, e.g. NX-1234`,
          );
          if (value === undefined) return;
          const ticket = value.trim().toUpperCase();
          if (ticket && !isPersonalFallback(ticket)) {
            notify("Enter a personal Jira issue key. ESD issues and the retired shared fallback are not allowed.", "error");
            return;
          }
          if (ticket) config.fallback_ticket = ticket;
          else delete config.fallback_ticket;
          writeSettings(file, config);
          refreshStatus();
          notify(ticket ? `Fallback issue: ${ticket}.` : "Fallback issue cleared — unresolved time is dropped.");
        };
        const day = localDay(new Date());
        const sid = sessionIdOf(ctx);

        /**
         * The settings panel. Most of what this command controls is state
         * rather than actions, and a panel shows every value at once instead
         * of requiring each to be discovered before it can be changed.
         *
         * The TUI components are imported dynamically: they exist only inside
         * pi, so a static import would break this package's dependency-free
         * tests and any non-TUI mode. Falling back to the menu keeps those
         * working.
         */
        const openConfigWindow = async (): Promise<boolean> => {
          if (ctx.mode !== "tui" || !ctx.hasUI) return false;

          let tuiKit: any;
          let agentKit: any;
          try {
            tuiKit = await import("@earendil-works/pi-tui");
            agentKit = await import("@earendil-works/pi-coding-agent");
          } catch {
            return false;
          }
          const { Container, SettingsList, Text } = tuiKit;
          const { getSettingsListTheme } = agentKit;
          if (!Container || !SettingsList || !Text || !getSettingsListTheme) return false;

          const readState = (): SettingsState => ({
            disabled: isDisabled(),
            config: readSettings(settingsFile()),
            authenticated: readConfig(settingsFile()) !== null,
            branchTicket: cachedBranchTicket(ctx.cwd || currentCwd),
            override: currentOverride(sid, day),
            storageDirectory: trackingRoot(),
          });

          const apply = (id: string, value: string) => {
            const effect = settingEffect(id, value, readState());
            try {
              switch (effect.kind) {
                case "enable-tracking":
                  rmSync(disabledMarker(defaultTrackingRoot()), { force: true });
                  break;
                case "disable-tracking":
                  mkdirSync(defaultTrackingRoot(), { recursive: true });
                  writeFileSync(disabledMarker(defaultTrackingRoot()), "");
                  break;
                case "set-dry-run":
                  setDryRun(settingsFile(), effect.dryRun);
                  break;
                case "set-override":
                  if (!sid) {
                    notify("No session id available — cannot set an override.", "error");
                    return;
                  }
                  record(classifyOverride({ sid, ticket: effect.ticket, now: nowSeconds() }));
                  break;
                case "rejected":
                  notify(effect.reason, "error");
                  return;
              }
              notify(describeEffect(effect));
            } catch {
              notify("Could not apply that change.", "error");
            } finally {
              refreshStatus();
            }
          };

          const state = readState();
          const rows = buildSettings(state);

          const action = await ctx.ui.custom((_tui: any, theme: any, _kb: any, done: (v?: unknown) => void) => {
            const container = new Container();
            container.addChild(new Text(theme.fg("accent", theme.bold("Tempo time tracking")), 1, 1));
            for (const line of describeSettings(state, trackedToday(day))) {
              container.addChild(new Text(theme.fg("muted", line), 1, 0));
            }

            const list = new SettingsList(
              rows,
              Math.min(rows.length + 2, 15),
              getSettingsListTheme(),
              (id: string, value: string) => {
                if (id === "storage" || id === "fallback") done(id);
                else apply(id, value);
              },
              () => done(undefined),
            );
            container.addChild(list);
            container.addChild(
              new Text(theme.fg("dim", "Actions: /tempo preview · /tempo setup · /tempo reconcile"), 1, 0),
            );

            return {
              render: (w: number) => container.render(w),
              invalidate: () => container.invalidate(),
              handleInput: (data: string) => list.handleInput?.(data),
            };
          });
          if (action === "storage" || action === "fallback") {
            if (action === "storage") await changeStorage();
            else await changeFallback();
            return openConfigWindow();
          }
          return true;
        };

        // Bare /tempo opens the menu rather than silently running one verb,
        // so every action is reachable without knowing any of them.
        if (!verb) {
          if (await openConfigWindow()) return;
          if (!ctx.hasUI) {
            verb = "status";
          } else {
            const chosen = await chooseVerb(ctx);
            if (!chosen) return;
            verb = chosen;
          }
        }

        switch (verb) {
          case "fallback": {
            await changeFallback();
            return;
          }
          case "storage": {
            await changeStorage();
            return;
          }
          case "config": {
            if (await openConfigWindow()) return;
            notify("The settings panel needs an interactive terminal.", "error");
            return;
          }

          case "status": {
            const lines = renderStatus(todaysEvents(day), {
              day,
              disabled: isDisabled(),
              source: "pi",
            });
            const config = readConfig(settingsFile());
            if (!config) {
              lines.push("", "Not configured — run /tempo setup to add a Tempo token.");
            } else if (config.dry_run) {
              lines.push("", "Dry run is ON — nothing is posted to Tempo (change it in /tempo).");
            }
            notify(lines.join("\n"));
            return;
          }

          case "setup": {
            if (!ctx.hasUI) {
              notify("Setup needs an interactive session.", "error");
              return;
            }

            const target = settingsFile();
            if (readConfig(target)) {
              const again = await ctx.ui.confirm("Tempo already configured", `Reconfigure ${target}?`);
              if (!again) {
                notify("Keeping the existing configuration.");
                return;
              }
            }

            let token: string | undefined;
            let accountId: string | undefined;
            let fallbackTicket: string | undefined;

            // Preferred path: the developer already authenticated Claude Code,
            // so the token never has to be typed into a terminal.
            const seed = seedFromConfig(readConfig(configFile(claudeTrackingRoot())));
            if (seed) {
              const reuse = await ctx.ui.confirm(
                "Reuse Claude Code credentials?",
                "Copy the existing Tempo token and Jira account id into Pi's auth.json. Pi keeps separate credentials that can be rotated independently.",
              );
              if (reuse) {
                token = seed.token;
                accountId = seed.accountId;
                fallbackTicket = seed.fallbackTicket;
              }
            }

            // Then the environment, which keeps the secret out of the TUI.
            token ??= process.env.TEMPO_API_TOKEN?.trim() || undefined;
            accountId ??= process.env.JIRA_ACCOUNT_ID?.trim() || undefined;

            if (!token) {
              token = (
                await ctx.ui.input(
                  "Tempo API token (visible while typing):",
                  "Jira > Apps > Tempo > Settings > API Integration",
                )
              )?.trim();
            }
            if (!accountId) {
              accountId = (await ctx.ui.input("Jira account id:", "e.g. 557058:0000-0000"))?.trim();
            }

            if (!token || !accountId) {
              notify("Setup cancelled — both a Tempo token and a Jira account id are required.", "error");
              return;
            }

            const verdict = await verifyTempoToken(token);
            if (verdict === "unauthorized") {
              notify("Tempo rejected that token — nothing was saved.", "error");
              return;
            }
            if (verdict === "unreachable") {
              // Offline is not the same as wrong; let the developer decide
              // rather than discarding a credential that may be fine.
              const anyway = await ctx.ui.confirm(
                "Could not reach Tempo",
                "The token could not be verified (network or API error). Save it anyway?",
              );
              if (!anyway) return;
            }

            const config = buildConfig({ token, accountId, fallbackTicket });
            if (!config) {
              notify("Setup failed — credentials were empty.", "error");
              return;
            }
            const settings = existsSync(target) ? readSettings(target) : config;
            writeConfig(target, { ...settings, tempo_api_token: token, jira_account_id: accountId });

            notify(
              [
                `Saved settings to ${target}; credentials to auth.json in the same directory (owner-only).`,
                verdict === "valid" ? "Token verified against Tempo." : "Token saved unverified.",
                "Run /tempo preview to see what a day would book before it is posted.",
              ].join("\n"),
            );
            return;
          }

          case "ticket": {
            let ticket = rest.find((a) => TICKET_KEY_RE.test(a));
            if (!ticket && ctx.hasUI && rest.length === 0) {
              // Asking beats rejecting: the key is often the one in the branch.
              const suggested = ticketSuggestions(ctx.cwd || currentCwd)[0];
              const typed = (
                await ctx.ui.input("Ticket key:", suggested ?? "NX-1234")
              )?.trim();
              if (typed && TICKET_KEY_RE.test(typed)) ticket = typed;
              else if (typed) {
                notify(`"${typed}" is not a ticket key like NX-1234.`, "error");
                return;
              }
            }
            if (!ticket) {
              notify("Usage: /tempo ticket NX-1234", "error");
              return;
            }
            if (!sid) {
              notify("No session id available — cannot set an override.", "error");
              return;
            }
            record(classifyOverride({ sid, ticket, now: nowSeconds() }));
            notify(`This session now books to ${ticket}.`);
            return;
          }

          case "preview": {
            const saved = readConfig(settingsFile());
            const config = readSettings(settingsFile());
            const result = buildPreview(
              todaysEvents(day),
              config,
              { branchTicket: cachedBranchTicket, ticketFile: tempoTicketFile },
              { day, dayFinal: false },
            );
            const lines = renderPreview(result, config);
            if (!saved) lines.push("Not configured — run /tempo setup before anything can be posted.");
            else if (config.dry_run) lines.push("Dry run is ON — none of this would be posted.");
            notify(lines.join("\n"));
            return;
          }

          case "clear": {
            if (!sid) {
              notify("No session id available — cannot clear an override.", "error");
              return;
            }
            record(classifyOverride({ sid, ticket: null, now: nowSeconds() }));
            notify("Override cleared — back to automatic detection.");
            return;
          }

          case "on": {
            rmSync(disabledMarker(defaultTrackingRoot()), { force: true });
            notify("Tempo tracking enabled.");
            return;
          }

          case "off": {
            // The tracking directory may not exist yet: a developer can turn
            // tracking off before anything has ever been captured.
            mkdirSync(defaultTrackingRoot(), { recursive: true });
            writeFileSync(disabledMarker(defaultTrackingRoot()), "");
            notify("Tempo tracking disabled.");
            return;
          }

          case "reconcile": {
            // The reconciler (Jira resolution, Tempo POST/PUT, scheduling)
            // is the next milestone; capture, accounting, credentials and the
            // preview land first.
            notify(
              "Reconciling is not wired up yet — use /tempo preview to see what it would post.",
              "error",
            );
            return;
          }

          default:
            notify(
              "Verbs: config | status | preview | setup | ticket NX-1234 | clear | reconcile | on | off",
              "error",
            );
        }
      } catch {
        notify("Tempo command failed.", "error");
      } finally {
        const input = statusSnapshot();
        if (input) await status.flush(input);
      }
    },
  });
}
