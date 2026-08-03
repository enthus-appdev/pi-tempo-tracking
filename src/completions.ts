/**
 * Argument completions for `/tempo`.
 *
 * Extension commands cannot declare an `argumentHint`, so without completions
 * the subcommands are invisible and have to be guessed. Every verb is
 * therefore offered with a description.
 *
 * Completion values are *whole argument strings*, matched against the argument
 * prefix with `startsWith`. That keeps one uniform rule for both the verb list
 * and richer suggestions like `ticket NX-1234`.
 *
 * Verbs that take an argument are ALSO offered in their complete form. pi
 * appends a space after completing a command name, which opens this list, but
 * not after completing an argument: accepting a bare `dry-run` leaves
 * `/tempo dry-run` with the popup closed and the cursor flush against the
 * text. It looks finished, so the argument is never discovered. Offering
 * `dry-run on` directly means every suggestion is runnable as-is.
 */

/** Structurally compatible with pi-tui's AutocompleteItem. */
export interface CompletionItem {
  value: string;
  label: string;
  description?: string;
}

export interface Verb {
  value: string;
  description: string;
}

export const VERBS: Verb[] = [
  { value: "config", description: "Open the settings panel — tracking, posting, session ticket" },
  { value: "status", description: "Today's tracked attention and configuration state" },
  { value: "preview", description: "Show what would be posted to Tempo today" },
  { value: "setup", description: "Configure the Tempo API token and Jira account" },
  { value: "ticket", description: "Book this session to a ticket — 'ticket NX-1234'" },
  { value: "clear", description: "Drop the override, back to automatic detection" },
  // The syntax is in the description because pi closes the popup when a
  // completion is accepted: selecting the bare verb reveals nothing further,
  // so the argument has to be legible before it is chosen.
  { value: "dry-run", description: "Posting on/off — 'dry-run' shows state, 'dry-run on|off' changes it" },
  { value: "reconcile", description: "Post tracked time to Tempo now (not available yet)" },
  { value: "on", description: "Enable tracking" },
  { value: "off", description: "Disable tracking" },
];

const DRY_RUN_ARGS: CompletionItem[] = [
  { value: "dry-run on", label: "on", description: "Compute worklogs but post nothing" },
  { value: "dry-run off", label: "off", description: "Go live — start posting real worklogs to Tempo" },
];

/**
 * Complete a `/tempo` argument.
 *
 * `ticketKeys` are contextual suggestions (the current branch's ticket, a
 * configured fallback). They are only offered once the developer is clearly
 * typing a ticket, so the top-level verb list stays short and readable.
 *
 * Returns null rather than an empty array when nothing matches, which is what
 * pi expects to mean "no completions".
 */
export function completeArguments(prefix: string, ticketKeys: string[] = []): CompletionItem[] | null {
  const items: CompletionItem[] = [];
  const seen = new Set<string>();

  // Each verb is followed by its concrete forms, so the argument is visible
  // next to the verb it belongs to rather than stranded at the end.
  for (const verb of VERBS) {
    items.push({ value: verb.value, label: verb.value, description: verb.description });

    if (verb.value === "dry-run") {
      items.push(...DRY_RUN_ARGS);
    }

    if (verb.value === "ticket") {
      for (const key of ticketKeys) {
        if (!key || seen.has(key)) continue;
        seen.add(key);
        items.push({
          value: `ticket ${key}`,
          label: `ticket ${key}`,
          description: "Book this session to this ticket",
        });
      }
    }
  }

  const matches = items.filter((item) => item.value.startsWith(prefix));
  return matches.length > 0 ? matches : null;
}
