/**
 * System-wide and enterprise managed settings layer for Omega CLI & TUI.
 *
 * Precedence: Managed settings > Project settings > User settings > Defaults.
 * Users and project repositories CANNOT override or weaken managed policy keys.
 *
 * Lookup order:
 *   1. OS system managed location (always checked first, cannot be disabled by env):
 *      - Linux:   `/etc/omega/managed-settings.json`
 *      - macOS:   `/Library/Application Support/Omega/managed-settings.json`
 *      - Windows: `%ProgramData%\Omega\managed-settings.json`
 *   2. Additive admin / MDM overlays (`OMEGA_MANAGED_SETTINGS_PATH`, `OMEGA_MANAGED_POLICY_CACHE_PATH`):
 *      On POSIX, only honored when the target file is root-owned (`uid === 0`) and not
 *      group- or world-writable (`mode & 0o022 === 0`). Additive overlays can only
 *      tighten an active system policy, never disable or weaken it.
 *
 * Fail-closed guarantee:
 *   If a system managed settings file exists but is unreadable, oversized, malformed JSON,
 *   or not a JSON object, Omega sets `failClosed: true` with restrictive lockdown defaults
 *   so an admin policy file cannot silently fail open.
 */
import { existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { SandboxNetworkPolicy, SandboxShellConfinementMode } from "@omega/core";
import { ownField } from "../own-fields.js";
import type { ChatMcpServerConfig } from "./config.js";
import type { ChatPermissionMode } from "./operator-state.js";

export const MANAGED_SETTINGS_PROTOCOL = "omega-managed-settings/v1";
export const MANAGED_SETTINGS_ENV_VAR = "OMEGA_MANAGED_SETTINGS_PATH";
const MAX_MANAGED_SETTINGS_BYTES = 512 * 1024;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** In-process test seam for simulating the OS system managed-settings path without root. Never env-driven. */
let managedSettingsSystemPathTestOverride: string | undefined;

export function setManagedSettingsSystemPathForTests(filePath: string | undefined): void {
  managedSettingsSystemPathTestOverride =
    filePath !== undefined ? path.resolve(filePath) : undefined;
}

export type ManagedLoginMethod =
  "api-key" | "oauth-browser" | "oauth-device" | "gateway" | "custom";

export interface ManagedToolPolicy {
  readonly allow?: readonly string[];
  readonly deny?: readonly string[];
  readonly ask?: readonly string[];
}

export interface ManagedMcpPolicy {
  readonly allowlist?: readonly string[];
  readonly denylist?: readonly string[];
  readonly allowedTransports?: readonly ("stdio" | "http" | "sse")[];
  readonly allowManagedOnly?: boolean;
  /** Pin MCP tool/prompt surfaces and refuse discovery when the HMAC ledger is unavailable. */
  readonly pinSurface?: boolean;
  readonly servers?: readonly ChatMcpServerConfig[];
}

export interface ManagedAuthPolicy {
  readonly forceLoginMethod?: ManagedLoginMethod;
  readonly allowedLoginMethods?: readonly ManagedLoginMethod[];
  readonly forceOrgId?: string;
  readonly allowedOrgIds?: readonly string[];
  readonly allowedProviders?: readonly string[];
}

export interface ManagedModelPolicy {
  readonly allowlist?: readonly string[];
  readonly denylist?: readonly string[];
  readonly defaultModel?: string;
}

export interface ManagedModePolicy {
  readonly disableBypassMode?: boolean;
  readonly disableFullAccessMode?: boolean;
  readonly disableAutoMode?: boolean;
  readonly disableAutoEditMode?: boolean;
  readonly allowedModes?: readonly ChatPermissionMode[];
  readonly defaultMode?: ChatPermissionMode;
  readonly defaultProfile?: string;
}

export interface ManagedSandboxPolicy {
  readonly confineShell?: SandboxShellConfinementMode;
  readonly network?: SandboxNetworkPolicy;
  readonly egressAllowlist?: readonly string[];
}

export interface ManagedTelemetryPolicy {
  readonly enabled?: boolean;
  readonly posthogHost?: string;
}

export interface ManagedPermissionProfileSpec {
  readonly description?: string;
  readonly mode: ChatPermissionMode;
  readonly sandboxNetwork?: SandboxNetworkPolicy;
  readonly egressAllowlist?: readonly string[];
  readonly tools?: ManagedToolPolicy;
}

export interface ManagedSettings {
  readonly allowManagedHooksOnly?: boolean;
  readonly disableHooks?: boolean;
  readonly hooks?: Record<string, unknown>;
  readonly tools?: ManagedToolPolicy;
  readonly mcp?: ManagedMcpPolicy;
  readonly auth?: ManagedAuthPolicy;
  readonly models?: ManagedModelPolicy;
  readonly modes?: ManagedModePolicy;
  readonly sandbox?: ManagedSandboxPolicy;
  readonly telemetry?: ManagedTelemetryPolicy;
  readonly defaultPermissionProfile?: string;
  readonly permissionProfiles?: Readonly<Record<string, ManagedPermissionProfileSpec>>;
}

export interface LoadedManagedSettings {
  readonly active: boolean;
  readonly failClosed?: boolean;
  readonly sourcePath?: string;
  readonly settings: ManagedSettings;
  readonly errors: readonly string[];
}

const FAIL_CLOSED_MANAGED_SETTINGS: ManagedSettings = Object.freeze({
  disableHooks: true,
  allowManagedHooksOnly: true,
  tools: { deny: ["*"] },
  mcp: { allowManagedOnly: true },
  modes: {
    disableBypassMode: true,
    disableFullAccessMode: true,
    disableAutoMode: true,
    disableAutoEditMode: true,
    allowedModes: ["plan"] as readonly ChatPermissionMode[],
  },
  models: { denylist: ["*"] },
  telemetry: { enabled: false },
  sandbox: {
    confineShell: "required" as const,
    network: "none" as const,
  },
});

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readString(obj: Record<string, unknown>, key: string): string | undefined {
  const v = ownField(obj, key);
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined;
}

function readBool(obj: Record<string, unknown>, key: string): boolean | undefined {
  const v = ownField(obj, key);
  return typeof v === "boolean" ? v : undefined;
}

function readStringArray(obj: Record<string, unknown>, key: string): readonly string[] | undefined {
  const v = ownField(obj, key);
  if (!Array.isArray(v)) return undefined;
  const out: string[] = [];
  for (const item of v) {
    if (typeof item === "string" && item.trim().length > 0) {
      out.push(item.trim());
    }
  }
  return out;
}

/** Normalize user-friendly network policy aliases (`off` -> `none`, `allowlist` -> `egress`). */
export function normalizeSandboxNetworkPolicy(
  raw: string | undefined,
): SandboxNetworkPolicy | undefined {
  if (raw === undefined) return undefined;
  const lower = raw.trim().toLowerCase();
  if (lower === "none" || lower === "off") return "none";
  if (lower === "egress" || lower === "allowlist") return "egress";
  if (lower === "full") return "full";
  return undefined;
}

function normalizePermissionMode(raw: unknown): ChatPermissionMode | undefined {
  if (raw === "default" || raw === "auto-edit" || raw === "plan" || raw === "full-access") {
    return raw;
  }
  return undefined;
}

export function normalizeManagedLoginMethod(raw: unknown): ManagedLoginMethod | undefined {
  if (
    raw === "api-key" ||
    raw === "oauth-browser" ||
    raw === "oauth-device" ||
    raw === "gateway" ||
    raw === "custom"
  ) {
    return raw;
  }
  return undefined;
}

function normalizeToolPolicy(raw: unknown): ManagedToolPolicy | undefined {
  if (!isPlainObject(raw)) return undefined;
  const allow = readStringArray(raw, "allow");
  const deny = readStringArray(raw, "deny");
  const ask = readStringArray(raw, "ask");
  if (allow === undefined && deny === undefined && ask === undefined) return undefined;
  return {
    ...(allow !== undefined ? { allow } : {}),
    ...(deny !== undefined ? { deny } : {}),
    ...(ask !== undefined ? { ask } : {}),
  };
}

/**
 * Simple, linear-time glob matching supporting `*` wildcards (case-insensitive).
 * Never constructs dynamic RegExp from policy input.
 */
export function matchesPolicyPattern(pattern: string, value: string): boolean {
  const p = pattern.trim().toLowerCase();
  const v = value.trim().toLowerCase();
  if (p === "*") return true;
  if (!p.includes("*")) return p === v;
  const parts = p.split("*");
  let cursor = 0;
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]!;
    if (part.length === 0) continue;
    if (i === 0) {
      if (!v.startsWith(part)) return false;
      cursor = part.length;
    } else if (i === parts.length - 1) {
      if (!v.endsWith(part) || v.length - part.length < cursor) return false;
      cursor = v.length;
    } else {
      const idx = v.indexOf(part, cursor);
      if (idx < 0) return false;
      cursor = idx + part.length;
    }
  }
  return true;
}

/** Canonical OS system managed settings path (never overridden by environment variables). */
export function systemManagedSettingsPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  if (managedSettingsSystemPathTestOverride !== undefined) {
    return managedSettingsSystemPathTestOverride;
  }
  if (platform === "darwin") {
    return "/Library/Application Support/Omega/managed-settings.json";
  }
  if (platform === "win32") {
    const programData = ownField(env, "ProgramData")?.trim() || "C:\\ProgramData";
    return path.join(programData, "Omega", "managed-settings.json");
  }
  return "/etc/omega/managed-settings.json";
}

/** Candidate managed settings paths for the current OS & environment. System path always comes first. */
export function managedSettingsCandidatePaths(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): readonly string[] {
  const candidates: string[] = [systemManagedSettingsPath(env, platform)];
  const explicit = ownField(env, "OMEGA_MANAGED_SETTINGS_PATH")?.trim();
  if (explicit !== undefined && explicit.length > 0) {
    const resolved = path.resolve(explicit);
    if (!candidates.includes(resolved)) candidates.push(resolved);
  }
  const cachePath = ownField(env, "OMEGA_MANAGED_POLICY_CACHE_PATH")?.trim();
  if (cachePath !== undefined && cachePath.length > 0) {
    const resolved = path.resolve(cachePath);
    if (!candidates.includes(resolved)) candidates.push(resolved);
  }
  return candidates;
}

function stripForbiddenKeys(raw: string): unknown {
  return JSON.parse(raw, (key, value: unknown) => (FORBIDDEN_KEYS.has(key) ? undefined : value));
}

export function parseManagedSettingsObject(raw: unknown): {
  readonly settings: ManagedSettings;
  readonly errors: readonly string[];
} {
  const errors: string[] = [];
  if (!isPlainObject(raw)) {
    return { settings: {}, errors: ["Managed settings root must be a JSON object."] };
  }
  const allowManagedHooksOnly = readBool(raw, "allowManagedHooksOnly");
  const disableHooks = readBool(raw, "disableHooks");
  const defaultPermissionProfile = readString(raw, "defaultPermissionProfile");
  const rawHooks = ownField(raw, "hooks");
  const hooks = isPlainObject(rawHooks) ? rawHooks : undefined;

  const tools = normalizeToolPolicy(ownField(raw, "tools"));

  let mcp: ManagedMcpPolicy | undefined;
  const rawMcp = ownField(raw, "mcp");
  if (isPlainObject(rawMcp)) {
    const allowlist = readStringArray(rawMcp, "allowlist");
    const denylist = readStringArray(rawMcp, "denylist");
    const rawTransports = readStringArray(rawMcp, "allowedTransports");
    const allowedTransports = rawTransports?.filter(
      (t): t is "stdio" | "http" | "sse" => t === "stdio" || t === "http" || t === "sse",
    );
    const allowManagedOnly = readBool(rawMcp, "allowManagedOnly");
    const pinSurface = readBool(rawMcp, "pinSurface");
    const rawServers = ownField(rawMcp, "servers");
    const servers = Array.isArray(rawServers)
      ? (rawServers.filter((s) => isPlainObject(s)) as unknown as ChatMcpServerConfig[])
      : undefined;
    mcp = {
      ...(allowlist !== undefined ? { allowlist } : {}),
      ...(denylist !== undefined ? { denylist } : {}),
      ...(allowedTransports !== undefined ? { allowedTransports } : {}),
      ...(allowManagedOnly !== undefined ? { allowManagedOnly } : {}),
      ...(pinSurface !== undefined ? { pinSurface } : {}),
      ...(servers !== undefined ? { servers } : {}),
    };
  }

  let auth: ManagedAuthPolicy | undefined;
  const rawAuth = ownField(raw, "auth");
  if (isPlainObject(rawAuth)) {
    const forceLoginMethod = normalizeManagedLoginMethod(ownField(rawAuth, "forceLoginMethod"));
    const rawMethods =
      readStringArray(rawAuth, "allowedLoginMethods") ?? readStringArray(rawAuth, "allowedMethods");
    const allowedLoginMethods = rawMethods
      ?.map((m) => normalizeManagedLoginMethod(m))
      .filter((m): m is ManagedLoginMethod => m !== undefined);
    const forceOrgId = readString(rawAuth, "forceOrgId");
    const allowedOrgIds =
      readStringArray(rawAuth, "allowedOrgIds") ?? readStringArray(rawAuth, "allowedOrgs");
    const allowedProviders = readStringArray(rawAuth, "allowedProviders");
    auth = {
      ...(forceLoginMethod !== undefined ? { forceLoginMethod } : {}),
      ...(allowedLoginMethods !== undefined ? { allowedLoginMethods } : {}),
      ...(forceOrgId !== undefined ? { forceOrgId } : {}),
      ...(allowedOrgIds !== undefined ? { allowedOrgIds } : {}),
      ...(allowedProviders !== undefined ? { allowedProviders } : {}),
    };
  }

  let models: ManagedModelPolicy | undefined;
  const rawModels = ownField(raw, "models");
  if (isPlainObject(rawModels)) {
    const allowlist = readStringArray(rawModels, "allowlist");
    const denylist = readStringArray(rawModels, "denylist");
    const defaultModel = readString(rawModels, "defaultModel");
    models = {
      ...(allowlist !== undefined ? { allowlist } : {}),
      ...(denylist !== undefined ? { denylist } : {}),
      ...(defaultModel !== undefined ? { defaultModel } : {}),
    };
  }

  let modes: ManagedModePolicy | undefined;
  const rawModes = ownField(raw, "modes");
  if (isPlainObject(rawModes)) {
    const disableBypassMode = readBool(rawModes, "disableBypassMode");
    const disableFullAccessMode = readBool(rawModes, "disableFullAccessMode");
    const disableAutoMode = readBool(rawModes, "disableAutoMode");
    const disableAutoEditMode = readBool(rawModes, "disableAutoEditMode");
    const rawAllowed = readStringArray(rawModes, "allowedModes");
    const allowedModes = rawAllowed
      ?.map((m) => normalizePermissionMode(m))
      .filter((m): m is ChatPermissionMode => m !== undefined);
    const defaultMode = normalizePermissionMode(ownField(rawModes, "defaultMode"));
    const defaultProfile = readString(rawModes, "defaultProfile");
    modes = {
      ...(disableBypassMode !== undefined ? { disableBypassMode } : {}),
      ...(disableFullAccessMode !== undefined ? { disableFullAccessMode } : {}),
      ...(disableAutoMode !== undefined ? { disableAutoMode } : {}),
      ...(disableAutoEditMode !== undefined ? { disableAutoEditMode } : {}),
      ...(allowedModes !== undefined ? { allowedModes } : {}),
      ...(defaultMode !== undefined ? { defaultMode } : {}),
      ...(defaultProfile !== undefined ? { defaultProfile } : {}),
    };
  }

  let sandbox: ManagedSandboxPolicy | undefined;
  const rawSandbox = ownField(raw, "sandbox");
  if (isPlainObject(rawSandbox)) {
    const rawConfine = readString(rawSandbox, "confineShell");
    const confineShell: SandboxShellConfinementMode | undefined =
      rawConfine === "auto" || rawConfine === "required" || rawConfine === "off"
        ? rawConfine
        : undefined;
    const network = normalizeSandboxNetworkPolicy(readString(rawSandbox, "network"));
    const egressAllowlist = readStringArray(rawSandbox, "egressAllowlist");
    sandbox = {
      ...(confineShell !== undefined ? { confineShell } : {}),
      ...(network !== undefined ? { network } : {}),
      ...(egressAllowlist !== undefined ? { egressAllowlist } : {}),
    };
  }

  let telemetry: ManagedTelemetryPolicy | undefined;
  const rawTelemetry = ownField(raw, "telemetry");
  if (isPlainObject(rawTelemetry)) {
    const enabled = readBool(rawTelemetry, "enabled");
    const posthogHost = readString(rawTelemetry, "posthogHost");
    telemetry = {
      ...(enabled !== undefined ? { enabled } : {}),
      ...(posthogHost !== undefined ? { posthogHost } : {}),
    };
  }

  let permissionProfiles: Record<string, ManagedPermissionProfileSpec> | undefined;
  const rawProfiles = ownField(raw, "permissionProfiles");
  if (isPlainObject(rawProfiles)) {
    const map: Record<string, ManagedPermissionProfileSpec> = Object.create(null) as Record<
      string,
      ManagedPermissionProfileSpec
    >;
    for (const key of Object.keys(rawProfiles)) {
      const entry = ownField(rawProfiles, key);
      if (!isPlainObject(entry)) continue;
      const mode = normalizePermissionMode(ownField(entry, "mode"));
      if (mode === undefined) {
        errors.push(`Managed permission profile "${key}" has invalid mode.`);
        continue;
      }
      const description = readString(entry, "description");
      const sandboxNetwork = normalizeSandboxNetworkPolicy(readString(entry, "sandboxNetwork"));
      const egressAllowlist = readStringArray(entry, "egressAllowlist");
      const profileTools = normalizeToolPolicy(ownField(entry, "tools"));
      map[key] = {
        ...(description !== undefined ? { description } : {}),
        mode,
        ...(sandboxNetwork !== undefined ? { sandboxNetwork } : {}),
        ...(egressAllowlist !== undefined ? { egressAllowlist } : {}),
        ...(profileTools !== undefined ? { tools: profileTools } : {}),
      };
    }
    if (Object.keys(map).length > 0) {
      permissionProfiles = map;
    }
  }

  return {
    settings: {
      ...(allowManagedHooksOnly !== undefined ? { allowManagedHooksOnly } : {}),
      ...(disableHooks !== undefined ? { disableHooks } : {}),
      ...(defaultPermissionProfile !== undefined ? { defaultPermissionProfile } : {}),
      ...(hooks !== undefined ? { hooks } : {}),
      ...(tools !== undefined ? { tools } : {}),
      ...(mcp !== undefined ? { mcp } : {}),
      ...(auth !== undefined ? { auth } : {}),
      ...(models !== undefined ? { models } : {}),
      ...(modes !== undefined ? { modes } : {}),
      ...(sandbox !== undefined ? { sandbox } : {}),
      ...(telemetry !== undefined ? { telemetry } : {}),
      ...(permissionProfiles !== undefined ? { permissionProfiles } : {}),
    },
    errors,
  };
}

function unionStrings(a?: readonly string[], b?: readonly string[]): readonly string[] | undefined {
  if (a === undefined && b === undefined) return undefined;
  return [...new Set([...(a ?? []), ...(b ?? [])])];
}

function intersectStrings(
  a?: readonly string[],
  b?: readonly string[],
): readonly string[] | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  const fromA = a.filter((item) => b.some((other) => matchesPolicyPattern(other, item)));
  const fromB = b.filter((item) => a.some((other) => matchesPolicyPattern(other, item)));
  return [...new Set([...fromA, ...fromB])];
}

function stricterNetwork(
  a?: SandboxNetworkPolicy,
  b?: SandboxNetworkPolicy,
): SandboxNetworkPolicy | undefined {
  const rank = (n?: SandboxNetworkPolicy): number =>
    n === "none" ? 3 : n === "egress" ? 2 : n === "full" ? 1 : 0;
  if (rank(a) === 0 && rank(b) === 0) return undefined;
  return rank(a) >= rank(b) ? a : b;
}

function stricterConfine(
  a?: SandboxShellConfinementMode,
  b?: SandboxShellConfinementMode,
): SandboxShellConfinementMode | undefined {
  const rank = (c?: SandboxShellConfinementMode): number =>
    c === "required" ? 3 : c === "auto" ? 2 : c === "off" ? 1 : 0;
  if (rank(a) === 0 && rank(b) === 0) return undefined;
  return rank(a) >= rank(b) ? a : b;
}

/** Merge an additive admin overlay on top of a base system policy without ever loosening restrictions. */
function mergeManagedSettingsRestrictive(
  base: ManagedSettings,
  extra: ManagedSettings,
): ManagedSettings {
  const toolsDeny = unionStrings(base.tools?.deny, extra.tools?.deny);
  const toolsAsk = unionStrings(base.tools?.ask, extra.tools?.ask);
  const toolsAllow = base.tools?.allow ?? extra.tools?.allow;
  const tools: ManagedToolPolicy | undefined =
    toolsDeny !== undefined || toolsAsk !== undefined || toolsAllow !== undefined
      ? {
          ...(toolsAllow !== undefined ? { allow: toolsAllow } : {}),
          ...(toolsDeny !== undefined ? { deny: toolsDeny } : {}),
          ...(toolsAsk !== undefined ? { ask: toolsAsk } : {}),
        }
      : undefined;

  const modelsAllow = intersectStrings(base.models?.allowlist, extra.models?.allowlist);
  const modelsDeny = unionStrings(base.models?.denylist, extra.models?.denylist);
  const defaultModel = base.models?.defaultModel ?? extra.models?.defaultModel;
  const models: ManagedModelPolicy | undefined =
    modelsAllow !== undefined || modelsDeny !== undefined || defaultModel !== undefined
      ? {
          ...(modelsAllow !== undefined ? { allowlist: modelsAllow } : {}),
          ...(modelsDeny !== undefined ? { denylist: modelsDeny } : {}),
          ...(defaultModel !== undefined ? { defaultModel } : {}),
        }
      : undefined;

  const mcpAllow = intersectStrings(base.mcp?.allowlist, extra.mcp?.allowlist);
  const mcpDeny = unionStrings(base.mcp?.denylist, extra.mcp?.denylist);
  const mcpManagedOnly =
    base.mcp?.allowManagedOnly === true || extra.mcp?.allowManagedOnly === true ? true : undefined;
  const mcpTransports =
    base.mcp?.allowedTransports !== undefined && extra.mcp?.allowedTransports !== undefined
      ? base.mcp.allowedTransports.filter((t) => extra.mcp!.allowedTransports!.includes(t))
      : (base.mcp?.allowedTransports ?? extra.mcp?.allowedTransports);
  const mcpPinSurface = base.mcp?.pinSurface === true || extra.mcp?.pinSurface === true ? true : undefined;
  const mcpServers = base.mcp?.servers ?? extra.mcp?.servers;
  const mcp: ManagedMcpPolicy | undefined =
    mcpAllow !== undefined ||
    mcpDeny !== undefined ||
    mcpManagedOnly !== undefined ||
    mcpTransports !== undefined ||
    mcpPinSurface !== undefined ||
    mcpServers !== undefined
      ? {
          ...(mcpAllow !== undefined ? { allowlist: mcpAllow } : {}),
          ...(mcpDeny !== undefined ? { denylist: mcpDeny } : {}),
          ...(mcpTransports !== undefined ? { allowedTransports: mcpTransports } : {}),
          ...(mcpManagedOnly !== undefined ? { allowManagedOnly: mcpManagedOnly } : {}),
          ...(mcpPinSurface !== undefined ? { pinSurface: mcpPinSurface } : {}),
          ...(mcpServers !== undefined ? { servers: mcpServers } : {}),
        }
      : undefined;

  const allowedModes =
    base.modes?.allowedModes !== undefined && extra.modes?.allowedModes !== undefined
      ? base.modes.allowedModes.filter((m) => extra.modes!.allowedModes!.includes(m))
      : (base.modes?.allowedModes ?? extra.modes?.allowedModes);
  const modes: ManagedModePolicy | undefined =
    base.modes !== undefined || extra.modes !== undefined
      ? {
          ...(base.modes?.disableBypassMode === true || extra.modes?.disableBypassMode === true
            ? { disableBypassMode: true }
            : {}),
          ...(base.modes?.disableFullAccessMode === true ||
          extra.modes?.disableFullAccessMode === true
            ? { disableFullAccessMode: true }
            : {}),
          ...(base.modes?.disableAutoMode === true || extra.modes?.disableAutoMode === true
            ? { disableAutoMode: true }
            : {}),
          ...(base.modes?.disableAutoEditMode === true || extra.modes?.disableAutoEditMode === true
            ? { disableAutoEditMode: true }
            : {}),
          ...(allowedModes !== undefined ? { allowedModes } : {}),
          ...(base.modes?.defaultMode !== undefined
            ? { defaultMode: base.modes.defaultMode }
            : extra.modes?.defaultMode !== undefined
              ? { defaultMode: extra.modes.defaultMode }
              : {}),
          ...(base.modes?.defaultProfile !== undefined
            ? { defaultProfile: base.modes.defaultProfile }
            : extra.modes?.defaultProfile !== undefined
              ? { defaultProfile: extra.modes.defaultProfile }
              : {}),
        }
      : undefined;

  const authAllowedMethods =
    base.auth?.allowedLoginMethods !== undefined && extra.auth?.allowedLoginMethods !== undefined
      ? base.auth.allowedLoginMethods.filter((m) => extra.auth!.allowedLoginMethods!.includes(m))
      : (base.auth?.allowedLoginMethods ?? extra.auth?.allowedLoginMethods);
  const authAllowedOrgs = intersectStrings(base.auth?.allowedOrgIds, extra.auth?.allowedOrgIds);
  const authAllowedProviders = intersectStrings(
    base.auth?.allowedProviders,
    extra.auth?.allowedProviders,
  );
  const auth: ManagedAuthPolicy | undefined =
    base.auth !== undefined || extra.auth !== undefined
      ? {
          ...(base.auth?.forceLoginMethod !== undefined
            ? { forceLoginMethod: base.auth.forceLoginMethod }
            : extra.auth?.forceLoginMethod !== undefined
              ? { forceLoginMethod: extra.auth.forceLoginMethod }
              : {}),
          ...(authAllowedMethods !== undefined ? { allowedLoginMethods: authAllowedMethods } : {}),
          ...(base.auth?.forceOrgId !== undefined
            ? { forceOrgId: base.auth.forceOrgId }
            : extra.auth?.forceOrgId !== undefined
              ? { forceOrgId: extra.auth.forceOrgId }
              : {}),
          ...(authAllowedOrgs !== undefined ? { allowedOrgIds: authAllowedOrgs } : {}),
          ...(authAllowedProviders !== undefined ? { allowedProviders: authAllowedProviders } : {}),
        }
      : undefined;

  const sbxNet = stricterNetwork(
    base.sandbox ? ownField(base.sandbox, "network") : undefined,
    extra.sandbox ? ownField(extra.sandbox, "network") : undefined,
  );
  const sbxConfine = stricterConfine(base.sandbox?.confineShell, extra.sandbox?.confineShell);
  const sbxEgress = intersectStrings(base.sandbox?.egressAllowlist, extra.sandbox?.egressAllowlist);
  const sandbox: ManagedSandboxPolicy | undefined =
    sbxNet !== undefined || sbxConfine !== undefined || sbxEgress !== undefined
      ? {
          ...(sbxConfine !== undefined ? { confineShell: sbxConfine } : {}),
          ...(sbxNet !== undefined ? { network: sbxNet } : {}),
          ...(sbxEgress !== undefined ? { egressAllowlist: sbxEgress } : {}),
        }
      : undefined;

  const mergedTelEnabled: boolean | undefined =
    base.telemetry?.enabled === false || extra.telemetry?.enabled === false
      ? false
      : (base.telemetry?.enabled ?? extra.telemetry?.enabled);
  const mergedTelHost = base.telemetry?.posthogHost ?? extra.telemetry?.posthogHost;
  const telemetry: ManagedTelemetryPolicy | undefined =
    base.telemetry !== undefined || extra.telemetry !== undefined
      ? {
          ...(mergedTelEnabled !== undefined ? { enabled: mergedTelEnabled } : {}),
          ...(mergedTelHost !== undefined ? { posthogHost: mergedTelHost } : {}),
        }
      : undefined;

  const permissionProfiles =
    base.permissionProfiles !== undefined || extra.permissionProfiles !== undefined
      ? { ...(extra.permissionProfiles ?? {}), ...(base.permissionProfiles ?? {}) }
      : undefined;

  return {
    ...(base.allowManagedHooksOnly === true || extra.allowManagedHooksOnly === true
      ? { allowManagedHooksOnly: true }
      : {}),
    ...(base.disableHooks === true || extra.disableHooks === true ? { disableHooks: true } : {}),
    ...((base.defaultPermissionProfile ?? extra.defaultPermissionProfile) !== undefined
      ? {
          defaultPermissionProfile: base.defaultPermissionProfile ?? extra.defaultPermissionProfile,
        }
      : {}),
    ...((base.hooks ?? extra.hooks) !== undefined
      ? { hooks: { ...(extra.hooks ?? {}), ...(base.hooks ?? {}) } }
      : {}),
    ...(tools !== undefined ? { tools } : {}),
    ...(mcp !== undefined ? { mcp } : {}),
    ...(auth !== undefined ? { auth } : {}),
    ...(models !== undefined ? { models } : {}),
    ...(modes !== undefined ? { modes } : {}),
    ...(sandbox !== undefined ? { sandbox } : {}),
    ...(telemetry !== undefined ? { telemetry } : {}),
    ...(permissionProfiles !== undefined ? { permissionProfiles } : {}),
  };
}

function loadManagedSettingsFile(
  filePath: string,
  options: { readonly requireRootOwnedOnPosix: boolean; readonly platform: NodeJS.Platform },
):
  | { readonly kind: "absent" }
  | { readonly kind: "ignored_unprivileged" }
  | { readonly kind: "fail_closed"; readonly error: string }
  | {
      readonly kind: "loaded";
      readonly settings: ManagedSettings;
      readonly errors: readonly string[];
    } {
  try {
    const st = statSync(filePath);
    if (!st.isFile()) return { kind: "absent" };
    if (options.requireRootOwnedOnPosix && options.platform === "win32") {
      return { kind: "ignored_unprivileged" };
    }
    if (options.requireRootOwnedOnPosix && options.platform !== "win32") {
      // Only trust an environment-supplied managed settings overlay if root owns it and non-root cannot modify it.
      let linkUidOk = true;
      try {
        const lst = lstatSync(filePath);
        if (lst.isSymbolicLink() && lst.uid !== 0) linkUidOk = false;
      } catch {
        linkUidOk = false;
      }
      if (!linkUidOk || st.uid !== 0 || (st.mode & 0o022) !== 0) {
        return { kind: "ignored_unprivileged" };
      }
    }
    if (st.size > MAX_MANAGED_SETTINGS_BYTES) {
      return {
        kind: "fail_closed",
        error: `Managed settings file "${filePath}" exceeds ${MAX_MANAGED_SETTINGS_BYTES} bytes.`,
      };
    }
    const raw = readFileSync(filePath, "utf8");
    const parsed = stripForbiddenKeys(raw);
    if (!isPlainObject(parsed)) {
      return {
        kind: "fail_closed",
        error: `Managed settings file "${filePath}" root must be a JSON object.`,
      };
    }
    const { settings, errors } = parseManagedSettingsObject(parsed);
    return { kind: "loaded", settings, errors };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return { kind: "absent" };
    }
    return {
      kind: "fail_closed",
      error: `Failed to load managed settings at "${filePath}": ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * Load the active system/enterprise managed settings layer, if present. Never throws.
 * Always reads the OS system path first; user-controlled env vars cannot disable or weaken it.
 * Fails closed when a present admin managed settings file is unreadable or malformed.
 */
export function loadManagedSettings(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): LoadedManagedSettings {
  const sysPath = systemManagedSettingsPath(env, platform);
  const sysResult = loadManagedSettingsFile(sysPath, { requireRootOwnedOnPosix: false, platform });

  if (sysResult.kind === "fail_closed") {
    return {
      active: true,
      failClosed: true,
      sourcePath: sysPath,
      settings: FAIL_CLOSED_MANAGED_SETTINGS,
      errors: [sysResult.error],
    };
  }

  let active = sysResult.kind === "loaded";
  let sourcePath: string | undefined = sysResult.kind === "loaded" ? sysPath : undefined;
  let merged: ManagedSettings = sysResult.kind === "loaded" ? sysResult.settings : {};
  const errors: string[] = sysResult.kind === "loaded" ? [...sysResult.errors] : [];

  // Optional additive admin overlays (only honored when root-owned & non-group/world-writable on POSIX).
  const extraPaths: string[] = [];
  const explicit = ownField(env, "OMEGA_MANAGED_SETTINGS_PATH")?.trim();
  if (explicit !== undefined && explicit.length > 0) {
    const resolved = path.resolve(explicit);
    if (resolved !== sysPath) extraPaths.push(resolved);
  }
  const cachePath = ownField(env, "OMEGA_MANAGED_POLICY_CACHE_PATH")?.trim();
  if (cachePath !== undefined && cachePath.length > 0) {
    const resolved = path.resolve(cachePath);
    if (resolved !== sysPath && !extraPaths.includes(resolved)) extraPaths.push(resolved);
  }

  for (const extraPath of extraPaths) {
    const extraResult = loadManagedSettingsFile(extraPath, {
      requireRootOwnedOnPosix: true,
      platform,
    });
    if (extraResult.kind === "loaded") {
      merged = active
        ? mergeManagedSettingsRestrictive(merged, extraResult.settings)
        : extraResult.settings;
      active = true;
      sourcePath ??= extraPath;
      errors.push(...extraResult.errors);
    } else if (extraResult.kind === "fail_closed") {
      return {
        active: true,
        failClosed: true,
        sourcePath: sourcePath ?? extraPath,
        settings: FAIL_CLOSED_MANAGED_SETTINGS,
        errors: [...errors, extraResult.error],
      };
    }
  }

  return {
    active,
    ...(sourcePath !== undefined ? { sourcePath } : {}),
    settings: merged,
    errors,
  };
}

/** Infer the login method implied by CLI/slash login flags (returns undefined when unspecified). */
export function inferManagedLoginMethodFromArgs(
  args: readonly string[],
): ManagedLoginMethod | undefined {
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === undefined) continue;
    if (
      token === "--api-key" ||
      token === "--key" ||
      token.startsWith("--api-key=") ||
      token.startsWith("--key=")
    ) {
      return "api-key";
    }
    if (token === "--device" || token === "--headless") {
      return "oauth-device";
    }
    if (token === "--oauth" || token === "--pkce" || token === "--browser" || token === "--reuse") {
      return "oauth-browser";
    }
    if (token === "--gateway" || token === "--gateway-url" || token.startsWith("--gateway-url=")) {
      return "gateway";
    }
    if (token === "--base-url" || token.startsWith("--base-url=")) {
      return "custom";
    }
  }
  return undefined;
}

/** Infer the active session login method from backend, environment, and stored connect metadata. */
export function inferActiveManagedLoginMethod(input: {
  readonly backend?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly connectAuthKind?: string;
}): ManagedLoginMethod | undefined {
  const env = input.env ?? process.env;
  const backend = input.backend?.trim().toLowerCase();
  if (input.connectAuthKind === "oauth-device") return "oauth-device";
  if (
    input.connectAuthKind === "oauth" ||
    input.connectAuthKind === "oauth-browser" ||
    input.connectAuthKind === "pkce"
  ) {
    return "oauth-browser";
  }
  if (input.connectAuthKind === "api-key" || input.connectAuthKind === "apiKey") return "api-key";
  if (backend === "gateway" || backend === "future-agi" || backend === "futureagi")
    return "gateway";
  if (backend === "ollama" || backend === "local" || backend === "lmstudio" || backend === "vllm")
    return "custom";
  if (ownField(env, "AGENTCC_API_KEY")?.trim() && ownField(env, "AGENTCC_BASE_URL")?.trim())
    return "gateway";
  if (ownField(env, "OMEGA_BASE_URL")?.trim()) return "custom";
  if (
    ownField(env, "ANTHROPIC_API_KEY")?.trim() ||
    ownField(env, "OPENAI_API_KEY")?.trim() ||
    ownField(env, "OPENROUTER_API_KEY")?.trim() ||
    ownField(env, "GEMINI_API_KEY")?.trim() ||
    ownField(env, "GOOGLE_API_KEY")?.trim() ||
    ownField(env, "GROQ_API_KEY")?.trim() ||
    ownField(env, "XAI_API_KEY")?.trim()
  ) {
    return "api-key";
  }
  // Inspect connect.json credential kind if present for the active backend (never reads secret values).
  if (backend !== undefined && backend.length > 0 && backend !== "echo") {
    try {
      const homeOverride = ownField(env, "OMEGA_HOME")?.trim();
      const home = homeOverride || path.join(ownField(env, "HOME")?.trim() || "", ".omega");
      const connectPath = path.join(home, "connect.json");
      if (home.length > 0 && existsSync(connectPath)) {
        const parsed = stripForbiddenKeys(readFileSync(connectPath, "utf8"));
        if (isPlainObject(parsed)) {
          const creds = ownField(parsed, "credentials");
          if (isPlainObject(creds)) {
            const entry = ownField(creds, backend);
            if (isPlainObject(entry)) {
              const kind = readString(entry, "kind") ?? readString(entry, "type");
              if (kind === "oauth" || kind === "oauth-browser") return "oauth-browser";
              if (kind === "oauth-device") return "oauth-device";
              if (kind === "apiKey" || kind === "api-key") return "api-key";
            }
          }
        }
      }
    } catch {
      // Ignore unreadable connect store during inference; fail-closed checks handle missing method.
    }
  }
  return undefined;
}

export type ManagedPolicyDecision =
  | { readonly decision: "deny"; readonly reason: string }
  | { readonly decision: "ask"; readonly reason: string }
  | { readonly decision: "allow"; readonly reason: string }
  | { readonly decision: "defer" };

/** Evaluate managed tool allow/deny/ask rules. Precedence: deny > ask > allow > defer. */
export function evaluateManagedToolPolicy(
  policy: ManagedToolPolicy | undefined,
  toolName: string,
  commandLine?: string,
): ManagedPolicyDecision {
  if (policy === undefined) return { decision: "defer" };
  const targets =
    commandLine !== undefined && commandLine.trim().length > 0
      ? [toolName, `${toolName}:${commandLine.trim()}`, commandLine.trim()]
      : [toolName];
  const matchesAny = (patterns: readonly string[] | undefined): string | undefined => {
    if (patterns === undefined || patterns.length === 0) return undefined;
    for (const pattern of patterns) {
      if (targets.some((target) => matchesPolicyPattern(pattern, target))) {
        return pattern;
      }
    }
    return undefined;
  };
  const denied = matchesAny(policy.deny);
  if (denied !== undefined) {
    return {
      decision: "deny",
      reason: `Tool "${toolName}" is denied by managed policy rule "${denied}".`,
    };
  }
  const asked = matchesAny(policy.ask);
  if (asked !== undefined) {
    return {
      decision: "ask",
      reason: `Tool "${toolName}" requires approval by managed policy rule "${asked}".`,
    };
  }
  const allowed = matchesAny(policy.allow);
  if (allowed !== undefined) {
    return {
      decision: "allow",
      reason: `Tool "${toolName}" is pre-approved by managed policy rule "${allowed}".`,
    };
  }
  return { decision: "defer" };
}

export interface ManagedMcpFilterResult {
  readonly allowed: readonly ChatMcpServerConfig[];
  readonly blocked: readonly { readonly name: string; readonly reason: string }[];
}

function mcpServerTransport(server: ChatMcpServerConfig): "stdio" | "http" | "sse" {
  const transport: unknown = ownField(server, "transport");
  if (transport === "sse") return "sse";
  if (transport === "http" || transport === "streamable-http") return "http";
  const url = ownField(server, "url");
  if (typeof url === "string" && url.trim().length > 0) return "http";
  return "stdio";
}

/** Apply managed MCP allowlist, denylist, transport restrictions, and allowManagedOnly override. */
export function filterMcpServersByManagedPolicy(
  settings: ManagedSettings,
  userAndProjectServers: readonly ChatMcpServerConfig[],
): ManagedMcpFilterResult {
  const mcp = settings.mcp;
  if (mcp === undefined) {
    return { allowed: userAndProjectServers, blocked: [] };
  }
  const managedServers = mcp.servers ?? [];
  const managedNames = new Set(managedServers.map((s) => s.name.toLowerCase()));
  const allowed: ChatMcpServerConfig[] = [...managedServers];
  const blocked: { readonly name: string; readonly reason: string }[] = [];

  for (const server of userAndProjectServers) {
    if (managedNames.has(server.name.toLowerCase())) {
      // Managed definition wins over user/project server with the same name.
      continue;
    }
    if (mcp.allowManagedOnly === true) {
      blocked.push({
        name: server.name,
        reason: "blocked by managed policy (mcp.allowManagedOnly=true)",
      });
      continue;
    }
    const transport = mcpServerTransport(server);
    if (mcp.allowedTransports !== undefined && !mcp.allowedTransports.includes(transport)) {
      blocked.push({
        name: server.name,
        reason: `transport "${transport}" is not in managed mcp.allowedTransports`,
      });
      continue;
    }
    const rawUrl = ownField(server, "url");
    let urlHost: string | undefined;
    if (typeof rawUrl === "string" && rawUrl.length > 0) {
      try {
        urlHost = new URL(rawUrl).hostname;
      } catch {
        /* ignore */
      }
    }
    const matchTargets = [
      server.name,
      ...(urlHost !== undefined ? [urlHost] : []),
      ...(typeof rawUrl === "string" ? [rawUrl] : []),
    ];
    if (
      mcp.denylist !== undefined &&
      mcp.denylist.some((pat) => matchTargets.some((t) => matchesPolicyPattern(pat, t)))
    ) {
      blocked.push({ name: server.name, reason: "matched managed mcp.denylist" });
      continue;
    }
    if (
      mcp.allowlist !== undefined &&
      !mcp.allowlist.some((pat) => matchTargets.some((t) => matchesPolicyPattern(pat, t)))
    ) {
      blocked.push({ name: server.name, reason: "not listed in managed mcp.allowlist" });
      continue;
    }
    allowed.push(server);
  }
  return { allowed, blocked };
}

export type ManagedCheckResult =
  { readonly allowed: true } | { readonly allowed: false; readonly reason: string };

/**
 * Enforce managed login method, organization, and provider restrictions.
 * Fails closed when `forceLoginMethod`, `allowedLoginMethods`, `forceOrgId`, or `allowedOrgIds`
 * is configured and the caller omits the required method or organization.
 */
export function checkManagedLoginPolicy(
  settings: ManagedSettings,
  attempt: {
    readonly method?: ManagedLoginMethod;
    readonly provider?: string;
    readonly orgId?: string;
  },
): ManagedCheckResult {
  const auth = settings.auth;
  const rawOrgId = ownField(attempt, "orgId");
  const attemptOrgId =
    typeof rawOrgId === "string" && rawOrgId.trim().length > 0 ? rawOrgId.trim() : undefined;
  if (auth === undefined) return { allowed: true };
  if (auth.forceLoginMethod !== undefined) {
    if (attempt.method === undefined) {
      return {
        allowed: false,
        reason: `Managed policy requires login method "${auth.forceLoginMethod}" (no login method specified).`,
      };
    }
    if (attempt.method !== auth.forceLoginMethod) {
      return {
        allowed: false,
        reason: `Managed policy requires login method "${auth.forceLoginMethod}" (attempted "${attempt.method}").`,
      };
    }
  }
  if (auth.allowedLoginMethods !== undefined) {
    if (attempt.method === undefined) {
      return {
        allowed: false,
        reason: `Managed policy requires an allowed login method (${auth.allowedLoginMethods.join(", ")}); none was specified.`,
      };
    }
    if (!auth.allowedLoginMethods.includes(attempt.method)) {
      return {
        allowed: false,
        reason: `Login method "${attempt.method}" is not allowed by managed policy (allowed: ${auth.allowedLoginMethods.join(", ")}).`,
      };
    }
  }
  if (
    auth.allowedProviders !== undefined &&
    attempt.provider !== undefined &&
    !auth.allowedProviders.some((p) => matchesPolicyPattern(p, attempt.provider!))
  ) {
    return {
      allowed: false,
      reason: `Provider "${attempt.provider}" is not permitted by managed policy (allowed: ${auth.allowedProviders.join(", ")}).`,
    };
  }
  if (auth.forceOrgId !== undefined) {
    if (attemptOrgId === undefined) {
      return {
        allowed: false,
        reason: `Managed policy requires organization "${auth.forceOrgId}" (pass --org ${auth.forceOrgId} or set OMEGA_ORG_ID).`,
      };
    }
    if (attemptOrgId !== auth.forceOrgId) {
      return {
        allowed: false,
        reason: `Managed policy restricts sign-in to organization "${auth.forceOrgId}" (attempted "${attemptOrgId}").`,
      };
    }
  }
  if (auth.allowedOrgIds !== undefined) {
    if (attemptOrgId === undefined) {
      return {
        allowed: false,
        reason: `Managed policy requires an allowed organization (${auth.allowedOrgIds.join(", ")}); pass --org or set OMEGA_ORG_ID.`,
      };
    }
    if (!auth.allowedOrgIds.includes(attemptOrgId)) {
      return {
        allowed: false,
        reason: `Organization "${attemptOrgId}" is not in managed allowedOrgIds (${auth.allowedOrgIds.join(", ")}).`,
      };
    }
  }
  return { allowed: true };
}

/** Enforce managed model allowlist and denylist. */
export function checkManagedModelPolicy(
  settings: ManagedSettings,
  modelId: string,
  providerId?: string,
): ManagedCheckResult {
  const models = settings.models;
  if (models === undefined) return { allowed: true };
  const candidates =
    providerId !== undefined && providerId.length > 0 && !modelId.includes("/")
      ? [modelId, `${providerId}/${modelId}`]
      : [modelId];
  if (
    models.denylist !== undefined &&
    models.denylist.some((pat) => candidates.some((c) => matchesPolicyPattern(pat, c)))
  ) {
    return {
      allowed: false,
      reason: `Model "${modelId}" is blocked by managed policy (models.denylist).`,
    };
  }
  if (models.allowlist !== undefined) {
    const matched = models.allowlist.some((pat) =>
      candidates.some((c) => matchesPolicyPattern(pat, c)),
    );
    if (!matched) {
      return {
        allowed: false,
        reason: `Model "${modelId}" is not permitted by managed policy (allowed models: ${models.allowlist.join(", ")}).`,
      };
    }
  }
  return { allowed: true };
}

/** Enforce managed permission mode locks (e.g. disableBypassMode / disableAutoMode / allowedModes). */
export function checkManagedModePolicy(
  settings: ManagedSettings,
  targetMode: ChatPermissionMode,
): ManagedCheckResult {
  const modes = settings.modes;
  if (modes === undefined) return { allowed: true };
  if (
    (modes.disableBypassMode === true || modes.disableFullAccessMode === true) &&
    targetMode === "full-access"
  ) {
    return {
      allowed: false,
      reason: 'Permission mode "full-access" (bypass) is disabled by managed policy.',
    };
  }
  if (
    (modes.disableAutoMode === true || modes.disableAutoEditMode === true) &&
    targetMode === "auto-edit"
  ) {
    return {
      allowed: false,
      reason: 'Permission mode "auto-edit" (auto) is disabled by managed policy.',
    };
  }
  if (modes.allowedModes !== undefined && !modes.allowedModes.includes(targetMode)) {
    return {
      allowed: false,
      reason: `Permission mode "${targetMode}" is not permitted by managed policy (allowed: ${modes.allowedModes.join(", ")}).`,
    };
  }
  return { allowed: true };
}
