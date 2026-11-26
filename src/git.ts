/**
 * Git evidence.
 *
 * A Jira key in the branch name is the strongest automatic signal for which
 * ticket a session belongs to, and the reconciler will use the same helper.
 */

import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";

const execAsync = promisify(execFile);

const TICKET_IN_BRANCH_RE = /[A-Z]+-\d+/;

/**
 * The ticket key in the current branch name, or null.
 *
 * Uses symbolic-ref rather than `rev-parse --abbrev-ref`, which resolves a
 * revision and therefore fails on a branch with no commits yet — exactly the
 * state a freshly created feature branch is in. symbolic-ref reads the branch
 * name itself, and exits non-zero on a detached HEAD, where there is no branch
 * to take a ticket from.
 *
 * Bounded and non-throwing: this runs on the interactive path (argument
 * completion fires per keystroke), so a directory that is not a repository or
 * a slow filesystem must fail quietly and quickly rather than stall the
 * editor.
 */
export async function branchTicketAsync(cwd: string, signal?: AbortSignal, timeoutMs = 2000): Promise<string | null> {
  if (!cwd) return null;
  try {
    const { stdout } = await execAsync("git", ["-C", cwd, "symbolic-ref", "--quiet", "--short", "HEAD"], {
      encoding: "utf8", timeout: timeoutMs, signal, maxBuffer: 64 * 1024,
    });
    return stdout.match(TICKET_IN_BRANCH_RE)?.[0] ?? null;
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}

export function branchTicket(cwd: string, timeoutMs = 2000): string | null {
  if (!cwd) return null;
  try {
    const branch = execFileSync("git", ["-C", cwd, "symbolic-ref", "--quiet", "--short", "HEAD"], {
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
      timeout: timeoutMs,
    }).trim();
    const match = branch.match(TICKET_IN_BRANCH_RE);
    return match ? match[0] : null;
  } catch {
    return null;
  }
}
