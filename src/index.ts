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

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";

import {
  classifyOverride,
  classifyPrompt,
  classifySessionStart,
  classifyToolResult,
  classifyUserBash,
} from "./classify.ts";
import { appendEvent, piSessionId, readLedger, type LedgerEvent } from "./ledger.ts";
import {
  claudeTrackingRoot,
  disabledMarker,
  ledgerFile,
  localDay,
  trackingRoot,
} from "./paths.ts";
import { renderStatus } from "./status.ts";

const nowSeconds = () => Math.floor(Date.now() / 1000);

function isDisabled(): boolean {
  try {
    return existsSync(disabledMarker(trackingRoot()));
  } catch {
    return false;
  }
}

/** Append one classified event, unless tracking is switched off. */
function record(event: LedgerEvent | null): void {
  if (!event) return;
  try {
    if (isDisabled()) return;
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

/**
 * Today's events from every agent.
 *
 * Status has to read Claude Code's ledger too, otherwise time the arbitration
 * assigns to the other agent would simply look missing.
 */
function todaysEvents(day: string): LedgerEvent[] {
  const mine = readLedger(ledgerFile(trackingRoot(), day), "pi");
  let theirs: LedgerEvent[] = [];
  try {
    theirs = readLedger(ledgerFile(claudeTrackingRoot(), day), "claude");
  } catch {
    theirs = [];
  }
  return [...mine, ...theirs];
}

const TICKET_KEY_RE = /^[A-Z]+-\d+$/;

export default function (pi: ExtensionAPI) {
  // Whether the turn about to start came from a human typing in the TUI.
  // `input` knows the origin; `before_agent_start` is where a prompt is
  // recorded. Headless runs (-p, JSON, RPC, extension-injected messages) fire
  // the same lifecycle as a person, and the entrypoint is invisible to the
  // reconciler later, so it must be captured here.
  let promptWasInteractive = false;

  pi.on("session_start", (_event, ctx) => {
    safely(() => {
      const sid = sessionIdOf(ctx);
      if (!sid) return;
      record(classifySessionStart({ sid, cwd: ctx.cwd, now: nowSeconds() }));
    });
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
    description: "Tempo time tracking — status, per-session ticket override, enable/disable",
    handler: async (args: string, ctx) => {
      const notify = (message: string, level: "info" | "error" = "info") => {
        if (ctx.hasUI) ctx.ui.notify(message, level);
      };

      try {
        const [verb = "status", ...rest] = (args ?? "").trim().split(/\s+/).filter(Boolean);
        const root = trackingRoot();
        const day = localDay(new Date());
        const sid = sessionIdOf(ctx);

        switch (verb) {
          case "status": {
            notify(
              renderStatus(todaysEvents(day), {
                day,
                disabled: isDisabled(),
                source: "pi",
              }).join("\n"),
            );
            return;
          }

          case "ticket": {
            const ticket = rest.find((a) => TICKET_KEY_RE.test(a));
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
            rmSync(disabledMarker(root), { force: true });
            notify("Tempo tracking enabled.");
            return;
          }

          case "off": {
            // The tracking directory may not exist yet: a developer can turn
            // tracking off before anything has ever been captured.
            mkdirSync(root, { recursive: true });
            writeFileSync(disabledMarker(root), "");
            notify("Tempo tracking disabled.");
            return;
          }

          case "run": {
            // The reconciler (Jira resolution, Tempo POST/PUT, scheduling)
            // is the next milestone; capture and accounting land first.
            notify("Reconciliation is not wired up yet in this version — see docs/DESIGN.md.", "error");
            return;
          }

          default:
            notify("Verbs: status | ticket NX-1234 | clear | run | on | off", "error");
        }
      } catch {
        notify("Tempo command failed.", "error");
      }
    },
  });
}
