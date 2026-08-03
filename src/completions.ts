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
  { value: "status", description: "Today's tracked attention and configuration state" },
  { value: "preview", description: "Show what would be posted to Tempo today" },
  { value: "setup", description: "Configure the Tempo API token and Jira account" },
  { value: "ticket", description: "Book this session to a ticket, e.g. ticket NX-1234" },
  { value: "clear", description: "Drop the override, back to automatic detection" },
  { value: "dry-run", description: "Show or change whether worklogs are actually posted" },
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
  const items: CompletionItem[] = VERBS.map((verb) => ({
    value: verb.value,
    label: verb.value,
    description: verb.description,
  }));

  if (prefix.startsWith("dry-run")) {
    items.push(...DRY_RUN_ARGS);
  }

  if (prefix.startsWith("ticket")) {
    const seen = new Set<string>();
    for (const key of ticketKeys) {
      if (!key || seen.has(key)) continue;
      seen.add(key);
      items.push({
        value: `ticket ${key}`,
        label: key,
        description: "Book this session to this ticket",
      });
    }
  }

  const matches = items.filter((item) => item.value.startsWith(prefix));
  return matches.length > 0 ? matches : null;
}
