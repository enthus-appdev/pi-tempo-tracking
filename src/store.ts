import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";

export type StoredObject = Record<string, unknown>;

export function readObject(file: string): StoredObject | null {
  let text: string;
  try { text = readFileSync(file, "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const value = JSON.parse(text);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Invalid configuration: ${file}`);
  return value;
}

export function writeObject(file: string, value: StoredObject): void {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    renameSync(temp, file);
    chmodSync(file, 0o600);
  } finally {
    rmSync(temp, { force: true });
  }
}

export function withoutCredentials(value: StoredObject): StoredObject {
  const { tempo_api_token, jira_account_id, ...settings } = value;
  return settings;
}

/** Auth is written first so interruption never loses credentials when stripping config. */
export function splitConfig(file: string, value: StoredObject): void {
  const authFile = join(dirname(file), "auth.json");
  const auth = credentials(value);
  if (auth) writeObject(authFile, auth);
  writeObject(file, withoutCredentials(value));
}

function credentials(value: StoredObject): StoredObject | null {
  if (!Object.hasOwn(value, "tempo_api_token") && !Object.hasOwn(value, "jira_account_id")) return null;
  if (typeof value.tempo_api_token !== "string" || !value.tempo_api_token ||
      typeof value.jira_account_id !== "string" || !value.jira_account_id) {
    throw new Error("Invalid stored credentials; existing files were preserved.");
  }
  return { tempo_api_token: value.tempo_api_token, jira_account_id: value.jira_account_id };
}

/** Migrate only Pi's own files; never rewrite a selected, potentially shared store. */
export function migrateConfig(root: string, resolve: (value: string) => string): void {
  const file = join(root, "config.json");
  const locator = join(root, "storage.json");
  const current = readObject(file);
  const legacy = readObject(locator);
  const selection = current?.storage_directory;
  if (selection != null && typeof selection !== "string") throw new Error("Invalid storage directory setting");
  if (typeof selection === "string" && selection.trim()) resolve(selection);
  if (legacy && !Object.hasOwn(current ?? {}, "storage_directory")) {
    const value = legacy.storage_directory;
    if (value != null && typeof value !== "string") throw new Error("Invalid storage directory setting");
    const selected = typeof value === "string" && value.trim() ? resolve(value) : root;
    const source = selected === root ? current : readObject(join(selected, "config.json"));
    const auth = readObject(join(root, "auth.json"));
    // The selected store was authoritative. Do not revive an inactive default config.
    const settings = withoutCredentials(source ?? {});
    if (auth && !credentials(auth)) throw new Error("Invalid auth.json; existing files were preserved.");
    const sourceAuth = credentials(source ?? {});
    if (!auth && sourceAuth) writeObject(join(root, "auth.json"), sourceAuth);
    if (existsSync(join(selected, ".disabled"))) {
      mkdirSync(root, { recursive: true });
      writeFileSync(join(root, ".disabled"), "", { mode: 0o600 });
    } else {
      rmSync(join(root, ".disabled"), { force: true });
    }
    writeObject(file, { ...settings, storage_directory: selected === root ? null : selected });
    rmSync(locator, { force: true });
    return;
  }
  if (current && (Object.hasOwn(current, "tempo_api_token") || Object.hasOwn(current, "jira_account_id"))) {
    const auth = readObject(join(root, "auth.json"));
    if (!auth) splitConfig(file, current);
    else {
      if (!credentials(auth)) throw new Error("Invalid auth.json; existing files were preserved.");
      writeObject(file, withoutCredentials(current));
    }
  }
  if (legacy) rmSync(locator, { force: true });
}
