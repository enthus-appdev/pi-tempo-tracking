/**
 * `.tempo-ticket` marker files.
 *
 * Lets a directory that carries no Jira key in its branch name still declare
 * which ticket work in it belongs to.
 */

import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const TICKET_RE = /^[A-Z]+-\d+$/;

/** How far up the tree to look before giving up. */
const MAX_DEPTH = 20;

/**
 * The ticket declared by the nearest ancestor `.tempo-ticket` file, or null.
 *
 * Bounded and non-throwing: this runs on interactive paths, and an unreadable
 * or malformed marker must be ignored rather than becoming a wrong ticket.
 */
export async function tempoTicketFileAsync(startDir: string, signal?: AbortSignal): Promise<string | null> {
  let dir = startDir;
  for (let depth = 0; depth < MAX_DEPTH && dir && dir !== "/"; depth++) {
    signal?.throwIfAborted();
    try {
      const content = (await readFile(join(dir, ".tempo-ticket"), { encoding: "utf8", signal })).trim();
      if (TICKET_RE.test(content)) return content;
    } catch {
      signal?.throwIfAborted();
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

export function tempoTicketFile(startDir: string): string | null {
  let dir = startDir;
  for (let depth = 0; depth < MAX_DEPTH && dir && dir !== "/"; depth++) {
    try {
      const content = readFileSync(join(dir, ".tempo-ticket"), "utf8").trim();
      if (TICKET_RE.test(content)) return content;
    } catch {
      // Keep walking: a missing marker at this level is the normal case.
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}
