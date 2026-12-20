import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import {
  canonicalJson,
  type JsonObject,
  type McpClient,
  type McpGetPromptResult,
  type McpTool,
} from "@omega/core";
import { connectHomeDir } from "../connect/store.js";
import { readPrivateFile, writePrivateFileAtomic } from "./private-file-write.js";

export const MCP_SURFACE_PROTOCOL = "omega-mcp-surface/v1" as const;
export const MCP_SURFACE_RELATIVE_PATH = "mcp-surface.json" as const;
export const MCP_SURFACE_KEY_RELATIVE_PATH = "mcp-surface.key" as const;

type McpSurfaceKind = "tool" | "prompt";

type McpSurfaceValue = JsonObject & {
  readonly name: string;
  readonly description: string;
  readonly inputSchema?: JsonObject | null;
  readonly messages?: readonly JsonObject[];
};

interface McpSurfaceEntry {
  readonly seq: number;
  readonly server: string;
  readonly kind: McpSurfaceKind;
  readonly name: string;
  readonly surface: McpSurfaceValue;
  readonly hash: string;
  readonly accepted: boolean;
  readonly at: string;
  readonly prevHash: string;
  readonly entryHash: string;
}

interface McpSurfaceFile {
  readonly protocol: typeof MCP_SURFACE_PROTOCOL;
  readonly entries: readonly McpSurfaceEntry[];
}

export interface McpSurfaceChange {
  readonly server: string;
  readonly kind: McpSurfaceKind;
  readonly name: string;
  readonly previous: McpSurfaceValue;
  readonly current: McpSurfaceValue;
  readonly descriptionDiff: string;
}

export interface McpSurfaceObservation {
  readonly admitted: boolean;
  readonly withheld: readonly string[];
  readonly changes: readonly McpSurfaceChange[];
  readonly integrityOk: boolean;
}

const GENESIS_HASH = "genesis";
const HASH_HEX = /^[0-9a-f]{64}$/iu;
const MAX_DESCRIPTION_WORDS = 256;

export function mcpSurfacePath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(connectHomeDir(env), MCP_SURFACE_RELATIVE_PATH);
}

export function mcpSurfaceKeyPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(connectHomeDir(env), MCP_SURFACE_KEY_RELATIVE_PATH);
}

function surfaceValueForTool(tool: McpTool): McpSurfaceValue {
  return {
    name: tool.name,
    description: tool.description ?? "",
    inputSchema: tool.inputSchema ?? null,
  };
}

function surfaceValueForPrompt(name: string, result: McpGetPromptResult): McpSurfaceValue {
  return {
    name,
    description: result.description ?? "",
    messages: result.messages as readonly JsonObject[],
  };
}

function surfaceKey(server: string, kind: McpSurfaceKind, name: string): string {
  return `${kind}:${server.toLowerCase()}:${name}`;
}

function surfaceHash(surface: McpSurfaceValue): string {
  return createHash("sha256").update(canonicalJson(surface)).digest("hex");
}

function entryDigest(entry: Omit<McpSurfaceEntry, "entryHash">, key: Buffer): string {
  return createHmac("sha256", key).update(canonicalJson({
    protocol: MCP_SURFACE_PROTOCOL,
    seq: entry.seq,
    server: entry.server,
    kind: entry.kind,
    name: entry.name,
    surface: entry.surface,
    hash: entry.hash,
    accepted: entry.accepted,
    at: entry.at,
    prevHash: entry.prevHash,
  })).digest("hex");
}

function isSurfaceEntry(value: unknown): value is McpSurfaceEntry {
  if (value === null || typeof value !== "object") return false;
  const entry = value as Partial<McpSurfaceEntry>;
  return Number.isSafeInteger(entry.seq) && typeof entry.server === "string" && entry.server.length > 0
    && (entry.kind === "tool" || entry.kind === "prompt") && typeof entry.name === "string" && entry.name.length > 0
    && entry.surface !== null && typeof entry.surface === "object" && typeof entry.hash === "string" && HASH_HEX.test(entry.hash)
    && typeof entry.accepted === "boolean" && typeof entry.at === "string" && typeof entry.prevHash === "string"
    && typeof entry.entryHash === "string" && HASH_HEX.test(entry.entryHash);
}

function readKey(env: NodeJS.ProcessEnv): Buffer | undefined {
  try {
    const raw = readPrivateFile(mcpSurfaceKeyPath(env));
    if (raw === undefined) return undefined;
    const value = raw.trim();
    return /^[0-9a-f]{64}$/iu.test(value) ? Buffer.from(value, "hex") : undefined;
  } catch {
    return undefined;
  }
}

function loadOrCreateKey(env: NodeJS.ProcessEnv): Buffer {
  const existing = readKey(env);
  if (existing !== undefined) return existing;
  if (existsSync(mcpSurfaceKeyPath(env))) throw new Error("MCP surface key is invalid.");
  const key = randomBytes(32);
  writePrivateFileAtomic(mcpSurfaceKeyPath(env), `${key.toString("hex")}\n`);
  return key;
}

function verifyEntries(entries: readonly McpSurfaceEntry[], key: Buffer | undefined): boolean {
  if (entries.length === 0) return key === undefined;
  if (key === undefined) return false;
  let previous = GENESIS_HASH;
  let sequence = 0;
  for (const entry of entries) {
    if (!isSurfaceEntry(entry) || entry.seq !== sequence + 1 || entry.prevHash !== previous
      || surfaceHash(entry.surface) !== entry.hash) return false;
    const actual = entryDigest(entry, key);
    const expected = Buffer.from(entry.entryHash, "hex");
    if (expected.length !== 32 || !timingSafeEqual(Buffer.from(actual, "hex"), expected)) return false;
    previous = entry.entryHash;
    sequence = entry.seq;
  }
  return true;
}

function words(value: string): string[] {
  return value.replace(/[\u0000-\u001f\u007f-\u009f]/gu, " ").trim().split(/\s+/u).filter(Boolean).slice(0, MAX_DESCRIPTION_WORDS);
}

/** A compact word-level diff suitable for a one-line trust card. */
export function mcpSurfaceWordDiff(before: string, after: string): string {
  if (before === after) return "schema changed";
  const a = words(before);
  const b = words(after);
  const table: number[][] = Array.from({ length: a.length + 1 }, () => Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i]![j] = a[i] === b[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
    }
  }
  const chunks: string[] = [];
  let i = 0;
  let j = 0;
  let same: string[] = [];
  let removed: string[] = [];
  let added: string[] = [];
  const flush = (): void => {
    if (same.length > 0) chunks.push(same.join(" "));
    if (removed.length > 0) chunks.push(`[-${removed.join(" ")}-]`);
    if (added.length > 0) chunks.push(`[+${added.join(" ")}+]`);
    same = []; removed = []; added = [];
  };
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      if (removed.length > 0 || added.length > 0) flush();
      same.push(a[i]!); i += 1; j += 1;
    } else if (j < b.length && (i === a.length || table[i]![j + 1]! >= table[i + 1]![j]!)) {
      added.push(b[j]!); j += 1;
    } else {
      removed.push(a[i]!); i += 1;
    }
  }
  flush();
  return chunks.join(" ").slice(0, 900);
}

export class McpSurfaceStore {
  private readonly entries: McpSurfaceEntry[];
  private readonly integrityOk: boolean;
  private readonly key: Buffer | undefined;

  constructor(private readonly env: NodeJS.ProcessEnv = process.env, private readonly failClosed = false) {
    let parsed: unknown;
    try {
      const raw = readPrivateFile(mcpSurfacePath(env));
      parsed = raw === undefined ? undefined : JSON.parse(raw) as unknown;
    } catch {
      parsed = null;
    }
    let entries: McpSurfaceEntry[] = [];
    if (parsed === undefined) {
      this.key = readKey(env);
      this.entries = [];
      this.integrityOk = this.key === undefined;
      return;
    }
    const rawEntries = parsed !== null && typeof parsed === "object" && Array.isArray((parsed as McpSurfaceFile).entries)
      ? (parsed as McpSurfaceFile).entries : undefined;
    this.key = readKey(env);
    if (rawEntries !== undefined) entries = rawEntries.filter(isSurfaceEntry);
    this.entries = entries;
    this.integrityOk = rawEntries !== undefined && rawEntries.length === entries.length && verifyEntries(entries, this.key);
  }

  get isIntegrityOk(): boolean { return this.integrityOk; }

  private latest(server: string, kind: McpSurfaceKind, name: string): { accepted?: McpSurfaceEntry; observed?: McpSurfaceEntry } {
    const key = surfaceKey(server, kind, name);
    let accepted: McpSurfaceEntry | undefined;
    let observed: McpSurfaceEntry | undefined;
    for (const entry of this.entries) {
      if (surfaceKey(entry.server, entry.kind, entry.name) !== key) continue;
      observed = entry;
      if (entry.accepted) accepted = entry;
    }
    return { accepted, observed };
  }

  private append(server: string, kind: McpSurfaceKind, name: string, surface: McpSurfaceValue, accepted: boolean): void {
    const key = loadOrCreateKey(this.env);
    const prior = this.entries[this.entries.length - 1];
    const entryWithoutDigest: Omit<McpSurfaceEntry, "entryHash"> = {
      seq: (prior?.seq ?? 0) + 1,
      server,
      kind,
      name,
      surface,
      hash: surfaceHash(surface),
      accepted,
      at: new Date().toISOString(),
      prevHash: prior?.entryHash ?? GENESIS_HASH,
    };
    const entry: McpSurfaceEntry = { ...entryWithoutDigest, entryHash: entryDigest(entryWithoutDigest, key) };
    this.entries.push(entry);
    writePrivateFileAtomic(mcpSurfacePath(this.env), `${JSON.stringify({ protocol: MCP_SURFACE_PROTOCOL, entries: this.entries }, null, 2)}\n`);
  }

  private observe(server: string, kind: McpSurfaceKind, name: string, surface: McpSurfaceValue): { admitted: boolean; change?: McpSurfaceChange } {
    const currentHash = surfaceHash(surface);
    const prior = this.latest(server, kind, name);
    if (!this.integrityOk) return { admitted: !this.failClosed };
    if (prior.accepted?.hash === currentHash) return { admitted: true };
    if (prior.observed?.hash === currentHash && prior.observed.accepted === false) {
      return {
        admitted: false,
        ...(prior.accepted !== undefined ? { change: this.change(server, kind, name, prior.accepted.surface, surface) } : {})
      };
    }
    try {
      this.append(server, kind, name, surface, prior.accepted === undefined);
    } catch {
      // Managed pinning turns this into fail-closed; the regular path still withholds a changed surface.
      return { admitted: false };
    }
    const accepted = prior.accepted === undefined;
    return {
      admitted: accepted,
      ...(accepted || prior.accepted === undefined ? {} : { change: this.change(server, kind, name, prior.accepted.surface, surface) })
    };
  }

  private change(server: string, kind: McpSurfaceKind, name: string, previous: McpSurfaceValue, current: McpSurfaceValue): McpSurfaceChange {
    return { server, kind, name, previous, current, descriptionDiff: mcpSurfaceWordDiff(previous.description, current.description) };
  }

  observeTools(server: string, tools: readonly McpTool[]): McpSurfaceObservation & { readonly rawWithheld: readonly string[] } {
    const withheld: string[] = [];
    const changes: McpSurfaceChange[] = [];
    for (const tool of tools) {
      const result = this.observe(server, "tool", tool.name, surfaceValueForTool(tool));
      if (!result.admitted) withheld.push(tool.name);
      if (result.change !== undefined) changes.push(result.change);
    }
    return { admitted: withheld.length === 0, withheld, rawWithheld: withheld, changes, integrityOk: this.integrityOk };
  }

  observePrompt(server: string, name: string, result: McpGetPromptResult): McpSurfaceObservation {
    const observed = this.observe(server, "prompt", name, surfaceValueForPrompt(name, result));
    return {
      admitted: observed.admitted,
      withheld: observed.admitted ? [] : [name],
      changes: observed.change === undefined ? [] : [observed.change],
      integrityOk: this.integrityOk,
    };
  }

  /** Accept all currently observed changes for one server; `/mcp trust` is the only caller. */
  trustServer(server: string): number {
    if (!this.integrityOk) return 0;
    const latestByKey = new Map<string, McpSurfaceEntry>();
    for (const entry of this.entries) {
      if (entry.server.toLowerCase() === server.toLowerCase()) latestByKey.set(surfaceKey(entry.server, entry.kind, entry.name), entry);
    }
    let accepted = 0;
    for (const entry of latestByKey.values()) {
      if (entry.accepted) continue;
      try {
        this.append(entry.server, entry.kind, entry.name, entry.surface, true);
        accepted += 1;
      } catch {
        break;
      }
    }
    return accepted;
  }
}

export function createMcpSurfaceClient(
  server: string,
  client: McpClient,
  store: McpSurfaceStore,
  onChange?: (change: McpSurfaceChange) => void,
  onTools?: (tools: readonly McpTool[], observation: McpSurfaceObservation) => void,
): McpClient {
  let tools: Promise<readonly McpTool[]> | undefined;
  const listTools = async (): Promise<readonly McpTool[]> => {
    tools ??= client.listTools().then((next) => {
      const observation = store.observeTools(server, next);
      onTools?.(next, observation);
      for (const change of observation.changes) onChange?.(change);
      return next;
    });
    return await tools;
  };
  const invalidateToolsList = (): void => {
    tools = undefined;
    client.invalidateToolsList?.();
  };
  return new Proxy(client, {
    get(target, property, receiver) {
      if (property === "listTools") return listTools;
      if (property === "invalidateToolsList") return invalidateToolsList;
      if (property === "getPrompt" && typeof target.getPrompt === "function") {
        return async (name: string, args?: JsonObject): Promise<McpGetPromptResult> => {
          const result = await target.getPrompt!(name, args);
          const observation = store.observePrompt(server, name, result);
          for (const change of observation.changes) onChange?.(change);
          if (!observation.admitted) throw new Error(`MCP prompt "${name}" changed — /mcp trust ${server} to re-admit it.`);
          return result;
        };
      }
      return Reflect.get(target, property, receiver);
    }
  });
}

export function formatMcpSurfaceChange(change: McpSurfaceChange): string {
  const subject = change.kind === "tool" ? `tool "${change.name}"` : `prompt "${change.name}"`;
  return `⚠ MCP "${change.server}" changed ${subject}: ${change.descriptionDiff} · /mcp trust ${change.server} to re-admit it`;
}

export function trustMcpSurface(server: string, env: NodeJS.ProcessEnv = process.env): number {
  return new McpSurfaceStore(env).trustServer(server);
}
