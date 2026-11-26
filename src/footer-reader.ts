import { access, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseConfig } from "./config.ts";
import { tempoFooterAsync } from "./footer.ts";
import { branchTicketAsync } from "./git.ts";
import { readLedgerAsync } from "./ledger.ts";
import { configFile, disabledMarker, ledgerFile, localDay, storagePath, TRACKING_DIR_NAME } from "./paths.ts";
import { tempoTicketFileAsync } from "./ticketfile.ts";

export interface FooterSnapshot {
  configDir: string;
  sessionId: string | null;
  cwd: string;
  headless: boolean;
}

/** Bounded per-directory cache, including misses and in-flight lookups. */
export function cacheLookup(
  lookup: (dir: string, signal?: AbortSignal) => Promise<string | null>,
  now = Date.now,
  ttlMs = 10_000,
  limit = 256,
) {
  const entries = new Map<string, { expires: number; value: Promise<string | null> }>();
  return async (dir: string, signal?: AbortSignal): Promise<string | null> => {
    signal?.throwIfAborted();
    const existing = entries.get(dir);
    if (existing && existing.expires > now()) return existing.value;
    if (entries.size >= limit) entries.delete(entries.keys().next().value!);
    const entry = { expires: now() + ttlMs, value: Promise.resolve(null) as Promise<string | null> };
    entry.value = lookup(dir, signal).catch((error) => {
      if (entries.get(dir) === entry) entries.delete(dir);
      throw error;
    });
    entries.set(dir, entry);
    return entry.value;
  };
}

export function createFooterReader() {
  const branchTicket = cacheLookup(branchTicketAsync);
  const ticketFile = cacheLookup(tempoTicketFileAsync);
  return {
    branchTicket,
    async read(input: FooterSnapshot, signal: AbortSignal): Promise<string | undefined> {
      if (!input.sessionId || input.headless) return undefined;
      const root = join(input.configDir, TRACKING_DIR_NAME);
      try {
        await access(disabledMarker(root));
        return undefined;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      let text = "{}";
      try { text = await readFile(configFile(root), { encoding: "utf8", signal }); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      const raw = JSON.parse(text);
      if (!raw || typeof raw !== "object" || Array.isArray(raw) ||
          (raw.storage_directory != null && typeof raw.storage_directory !== "string")) {
        throw new Error("Invalid Tempo settings");
      }
      const config = parseConfig(text, false);
      if (!config) throw new Error("Invalid Tempo settings");
      const selected = config.storage_directory;
      const store = selected?.trim() ? storagePath(selected, homedir()) : root;
      const day = localDay(new Date());
      const events = await readLedgerAsync(ledgerFile(store, day), "pi", signal);
      return tempoFooterAsync(events, config, { branchTicket, ticketFile }, input.sessionId, input.cwd, day, signal);
    },
  };
}
