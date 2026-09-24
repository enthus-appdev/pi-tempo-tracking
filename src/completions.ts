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
 * `ticket` is also offered in complete form. pi appends a space after
 * completing a command name, which opens this list, but not after completing
 * an argument: accepting a bare verb leaves the popup closed and the cursor
 * flush against the text, so the argument is never discovered. Offering
 * `ticket NX-1234` directly means every suggestion is runnable as-is.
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
  { value: "fallback", description: "Set or clear your personal fallback issue" },
  { value: "storage", description: "Choose the storage directory for tracking reads and writes" },
  { value: "status", description: "Today's tracked attention and configuration state" },
  { value: "preview", description: "Show what would be posted to Tempo today" },
  { value: "setup", description: "Configure the Tempo API token and Jira account" },
  { value: "ticket", description: "Book this session to a ticket — 'ticket NX-1234'" },
  { value: "clear", description: "Drop the override, back to automatic detection" },
  { value: "reconcile", description: "Post tracked time to Tempo now (not available yet)" },
  { value: "on", description: "Enable tracking" },
  { value: "off", description: "Disable tracking" },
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
