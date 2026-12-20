import { describeKernelRules, type JsonObject, type MemoryBlock, type Message, type SandboxNetworkNoneHostInput, type ToolDefinition } from "@omega/core";
import { ownField } from "../own-fields.js";
import type { BackgroundExecutionReceipt } from "./background-execution-receipt.js";
import { outcomeLine, type TurnOutcomes } from "./turn-outcomes.js";
import { chatStyle, sectionRule, type ChatStyle } from "./theme.js"; import { countTranscriptTurns, type TranscriptTurnCount } from "./transcript-turns.js";
import { chatSandboxReceipt } from "./sandbox-policy.js";
import { parseWebFetchAllowedDomains } from "./web-fetch-egress-gate.js";
import { formatChatModelLabel, requestedModelName, type ChatRequestedModel } from "./session-model-label.js";
import { formatSocietyLaneTreeLine, type SocietyLaneTreeSummary } from "./society-lane-tree.js";
import type { CognitionClassification } from "../chat-cognition-header.js";
import type { SentinelStatus } from "../chat-sentinel.js";
import type { ChatConfig, ChatMcpServerConfig } from "./config.js";
import type { ConfigKeyProvenance } from "./config-forensics.js";
import { mcpServerToolPrefix, type ChatMcpBridgeDiagnostic, type ChatMcpToolOutage } from "./mcp-bridge.js";
import { computeMcpSmartRoutingPlan, type McpSmartRoutingPlan } from "./mcp-tool-selection.js";
import { formatLivingMemoryStatusLine, type LivingMemoryTelemetry } from "./living-memory-bridge.js";
import type { TrajectDbBridgeStatus } from "./trajectdb-bridge.js";
import type { VerifyTreeMode } from "./verify-tree.js";
import {
  ACTIVITY_ALIASES,
  ACTIVITY_STOP_COMMANDS,
  CHAT_ACTIVITY_STATE_GUIDE
} from "./activity-surface.js";
import {
  describePermissionMode,
  formatOperatorOneLine,
  type ChatKeymapMode,
  type ChatOperatorSnapshot,
  type ChatPermissionMode
} from "./operator-state.js";
import {
  buildChatLiveTerminalUxReceipt,
  formatLiveTerminalUxOneLine
} from "./live-terminal-ux.js";
import {
  buildChatRouteCommandPolicy,
  type ChatRouteCommandPolicy
} from "./route-command-policy.js";
import type { ChatAgentFileInventory, ChatSkillFileInventory } from "./file-backed-inventory.js";
import {
  buildChatM1ComponentReleaseManifest,
  type ChatM1ComponentRelease,
  type ChatM1ComponentReleaseManifest,
  type ChatM1ComponentReleaseStatus
} from "./component-release.js";
import {
  CHAT_M1_TEAM_SOCIETY_COMMAND_ONLY_INSPECTION_COMMANDS,
  CHAT_M1_TOOL_MCP_COMMAND_ONLY_INSPECTION_COMMANDS,
  buildChatM1RouteBridgeCoverage,
  type ChatM1RouteBridgeCoverage
} from "./m1-acceptance-verification.js";
import { chatProviderSetupDetail } from "./provider-catalog.js";
import {
  CHAT_SETUP_ANSWER_FILE_DRY_RUN_COMMAND,
  CHAT_SETUP_BOOTSTRAP_WRITE_COMMAND,
  CHAT_SETUP_BOOTSTRAP_COMMAND,
  CHAT_SETUP_COMMAND_REFERENCE,
  CHAT_SETUP_NEXT_COMMAND,
  CHAT_SETUP_STATUS_COMMAND,
  buildChatSetupFirstRunSummary,
  buildChatSetupRemediationBridge,
  offeredSetupNextCommand,
  type ChatSetupFirstRunSummary,
  type ChatSetupNextStatus,
  type ChatSetupCommandReference
} from "./setup-wizard.js";
import { displayChatCommandForHuman } from "./command-center.js";
import { isMaintainerCommandHidden } from "./command-retirement.js";
import type { ChatTeamCommandReference } from "./subagents.js";
import type { ChatBackgroundTaskOrigin } from "./background-task-origin.js";
import { buildChatSharedHealthRef } from "./shared-health.js";
import { CHAT_FAILURE_RECOVERY_COMMANDS } from "./retry-surface.js";
import { confinementReportUnconfined } from "./shell-confinement-posture.js";
import {
  formatWorkflowCockpitSummary, formatWorkflowCockpitSummaryForUser,
  type ChatWorkflowCockpitSummary
} from "./workflow-cockpit-summary.js";

export interface ChatStatusBackgroundTask {
  readonly id: string;
  readonly target: string;
  readonly task: string;
  readonly status: "running" | "done" | "failed" | "stale" | "cancelled";
  readonly startedAt: string;
  readonly carriedTurns: number;
  readonly completedAt?: string;
  readonly result?: string;
  readonly error?: string;
  readonly executionReceipt?: BackgroundExecutionReceipt;
  readonly origin?: ChatBackgroundTaskOrigin;
  /** Only its size reaches `/tasks --json`; the transcript itself never does. */
  readonly transcript?: { readonly messages: readonly unknown[] };
  readonly workflowRun?: import("./background-workflow-ref.js").ChatBackgroundWorkflowRunRef;
  readonly artifact?: {
    readonly id: string;
    readonly taskId: string;
    readonly agent: string;
    readonly scope: string;
    readonly task: string;
    readonly result: string;
    readonly createdAt: string;
    readonly carriedTurns: number;
    readonly origin?: ChatBackgroundTaskOrigin;
    readonly worktree?: {
      readonly path: string;
      readonly branch: string;
      readonly baseRef: string;
      readonly createdAt: string;
      readonly status?: string;
      readonly diffStat?: string;
      readonly diffSummary?: string;
    };
    readonly mergeReceipts?: readonly {
      readonly id: string;
      readonly artifactId: string;
      readonly taskId: string;
      readonly mergedAt: string;
      readonly turn: number;
      readonly status: "applied" | "no_changes";
      readonly edits: readonly {
        readonly path: string;
        readonly action: "created" | "modified";
        readonly removedLines: number;
        readonly addedLines: number;
      }[];
    }[];
  };
}

export interface ChatPinnedContextStatus {
  readonly path: string;
  readonly mode: "editable" | "read-only";
  readonly addedAt?: string;
}

export interface ChatSubAgentStatusDescriptor {
  readonly id: string;
  readonly name: string;
  readonly scope: "read-only" | "all";
}

export const AGENT_CONTROL_PROTOCOL = "omega-chat-agent-control/v0";

export function formatMcpToolOutage({ server, state, withheldTools }: ChatMcpToolOutage): string {
  return `MCP ${server}: ${state} — withheld tools: ${withheldTools.join(", ") || "none"}. /mcp reconnect ${server} retries the connection in full-screen chat.`;
}

export function formatToolsInventory(
  tools: readonly ToolDefinition[],
  mcpNames: ReadonlySet<string>,
  json: boolean,
  filter: ChatToolInventoryFilter = {},
  options: { readonly color?: boolean; readonly width?: number; readonly workflow?: ChatWorkflowCockpitSummary; readonly mcpOutages?: readonly ChatMcpToolOutage[] } = {}
): string {
  const outages = options.mcpOutages ?? [];
  const withheld = new Set(outages.flatMap(({ withheldTools }) => withheldTools));
  const outageLines = outages.map((outage) => `  ${formatMcpToolOutage(outage)}`);
  const allRows: ChatToolInventoryRow[] = tools.filter(({ name }) => !withheld.has(name)).map((tool) => {
    const annotations = tool.annotations;
    const risk = annotations?.risk ?? "unspecified";
    const readOnly = annotations?.readOnly === true;
    const destructive = annotations?.destructive === true;
    const source: "builtin" | "mcp" = mcpNames.has(tool.name) ? "mcp" : "builtin";
    return {
      name: tool.name,
      risk,
      readOnly,
      destructive,
      source,
      description: tool.description,
      inputSchema: summarizeToolInputSchema(tool.inputSchema)
    };
  });
	  const rows = filterToolRows(allRows, filter);
	  const viaMcp = rows.filter((row) => row.source === "mcp").length;
	  const query = formatToolFilterMetadata(filter, rows.length, allRows.length);
	  if (json) {
	    return `${JSON.stringify({
	      protocol: "omega-chat-tools/v0",
	      command: "/tools --json",
	      tools: rows,
	      total: rows.length,
	      available: allRows.length,
	      viaMcp,
	      ...(outages.length > 0 ? { mcpOutages: outages } : {}),
	      ...(query !== undefined ? { query } : {}),
	      ...(options.workflow !== undefined ? { workflow: options.workflow } : {}),
	      safety: {
	        runsCommands: false,
	        readsSecrets: false,
	        writes: false,
	        startsServer: false,
	        liveNetwork: false,
	        modelTurn: false,
	        rawSchemasIncluded: false
	      },
	      next: [
	        "/tools --mcp --json",
	        "/tools --risk low --read-only --json",
	        "/capabilities --json",
	        "/mcp --json",
	        "/resources --json",
	        "/prompts --json",
	        "/commands tools --json"
	      ]
	    })}\n`;
	  }
  const filterSummary = renderToolFilterSummary(filter);
  if (rows.length === 0) {
    const empty = filterSummary.length > 0
      ? `\n  No tools matched ${filterSummary}. ${allRows.length} tool(s) are available.\n`
      : "\n  No tools available to this agent.\n";
    return outageLines.length === 0 ? empty : `${empty}${outageLines.join("\n")}\n`;
  }
  const s = chatStyle(options.color === true);
  const width = Math.min(options.width ?? 60, 60);
  const nameWidth = Math.min(Math.max(...rows.map((row) => row.name.length)), 22);
  const body = rows
    .map((row) => {
      const dot = row.source === "mcp" ? s.accent("●") : s.muted("·");
      const mode = row.readOnly ? s.success("read-only") : row.destructive ? s.warn("writes/acts") : s.muted("—");
      const desc = row.description.length > 56 ? `${row.description.slice(0, 55)}…` : row.description;
      // pad the styled mode by its visible (unstyled) length so columns stay aligned with color on
      const modePad = " ".repeat(Math.max(0, 11 - (row.readOnly ? 9 : row.destructive ? 11 : 1)));
      return `   ${dot} ${s.accent(row.name.padEnd(nameWidth))}  ${s.muted(String(row.risk).padEnd(11))} ${mode}${modePad} ${s.muted(desc)}`;
    })
    .join("\n");
  const mcpNote = viaMcp > 0 ? ` · ${viaMcp} via MCP` : "";
  const matched = filterSummary.length > 0 ? ` · ${rows.length}/${allRows.length} by ${filterSummary}` : "";
  return [
    "",
    `  ${sectionRule(`tools · ${rows.length}${mcpNote}${matched}`, width, s)}`,
    body,
    ...outageLines,
    "",
    ...(options.workflow !== undefined ? [`  ${s.muted(`workflow ${formatWorkflowCockpitSummary(options.workflow)}`)}`] : []),
    `  ${s.muted("/tools --mcp  ·  /tools --risk low --read-only  ·  /capabilities  ·  /mcp")}`,
    ""
  ].join("\n");
}

export interface ChatToolInventoryFilter {
  readonly query?: string;
  readonly source?: "builtin" | "mcp";
  readonly risk?: string;
  readonly access?: "read-only" | "writes";
}

interface ChatToolInventoryRow {
  readonly name: string;
  readonly description: string;
  readonly source: "builtin" | "mcp";
  readonly risk: string;
  readonly readOnly: boolean;
  readonly destructive: boolean;
  readonly inputSchema: ChatToolInputSchemaSummary;
}

interface ChatToolInputSchemaSummary {
  readonly type: string;
  readonly required: readonly string[];
  readonly propertyCount: number;
  readonly properties: readonly ChatToolInputPropertySummary[];
  readonly additionalProperties?: boolean;
  readonly rawSchemaIncluded: false;
}

interface ChatToolInputPropertySummary {
  readonly name: string;
  readonly type: string;
  readonly required: boolean;
  readonly description?: string;
  readonly enumCount?: number;
}

const TOOL_SCHEMA_KEYWORDS = new Set([
  "$schema",
  "$defs",
  "additionalProperties",
  "allOf",
  "anyOf",
  "description",
  "enum",
  "items",
  "oneOf",
  "properties",
  "required",
  "title",
  "type"
]);

function summarizeToolInputSchema(schema: JsonObject): ChatToolInputSchemaSummary {
  const type = typeof schema.type === "string" ? schema.type : "object";
  const required = Array.isArray(schema.required)
    ? schema.required.filter((value): value is string => typeof value === "string")
    : [];
  const properties = toolInputProperties(schema)
    .map(([name, value]) => summarizeToolInputProperty(name, value, required.includes(name)))
    .sort((a, b) => a.name.localeCompare(b.name));
  return {
    type,
    required,
    propertyCount: properties.length,
    properties,
    ...(typeof schema.additionalProperties === "boolean" ? { additionalProperties: schema.additionalProperties } : {}),
    rawSchemaIncluded: false
  };
}

function toolInputProperties(schema: JsonObject): [string, unknown][] {
  if (isPlainObject(schema.properties)) {
    return Object.entries(schema.properties);
  }
  return Object.entries(schema).filter(([key, value]) => !TOOL_SCHEMA_KEYWORDS.has(key) && isPlainObject(value));
}

function summarizeToolInputProperty(
  name: string,
  value: unknown,
  required: boolean
): ChatToolInputPropertySummary {
  const property = isPlainObject(value) ? value : {};
  const enumValue = property.enum;
  return {
    name,
    type: toolInputPropertyType(property),
    required,
    ...(typeof property.description === "string" ? { description: property.description } : {}),
    ...(Array.isArray(enumValue) ? { enumCount: enumValue.length } : {})
  };
}

function toolInputPropertyType(property: JsonObject): string {
  if (typeof property.type === "string") {
    return property.type;
  }
  if (Array.isArray(property.type)) {
    return property.type.filter((value): value is string => typeof value === "string").join("|") || "unknown";
  }
  if (Array.isArray(property.enum)) {
    return "enum";
  }
  if (Array.isArray(property.anyOf)) {
    return "anyOf";
  }
  if (Array.isArray(property.oneOf)) {
    return "oneOf";
  }
  if (Array.isArray(property.allOf)) {
    return "allOf";
  }
  return "unknown";
}

function isPlainObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function filterToolRows(rows: readonly ChatToolInventoryRow[], filter: ChatToolInventoryFilter): readonly ChatToolInventoryRow[] {
  const query = normalizeToolSearch(filter.query ?? "");
  const risk = normalizeToolSearch(filter.risk ?? "");
  return rows.filter((row) => {
    if (filter.source !== undefined && row.source !== filter.source) {
      return false;
    }
    if (filter.access === "read-only" && !row.readOnly) {
      return false;
    }
    if (filter.access === "writes" && row.readOnly) {
      return false;
    }
    if (risk.length > 0 && normalizeToolSearch(row.risk) !== risk) {
      return false;
    }
    if (query.length === 0) {
      return true;
    }
    const haystack = normalizeToolSearch(`${row.name} ${row.description} ${row.source} ${row.risk}`);
    return haystack.includes(query);
  });
}

function formatToolFilterMetadata(filter: ChatToolInventoryFilter, matched: number, total: number): {
  readonly input?: string;
  readonly source?: "builtin" | "mcp";
  readonly risk?: string;
  readonly access?: "read-only" | "writes";
  readonly matched: number;
  readonly total: number;
} | undefined {
  if (filter.query === undefined && filter.source === undefined && filter.risk === undefined && filter.access === undefined) {
    return undefined;
  }
  return {
    ...(filter.query !== undefined ? { input: filter.query } : {}),
    ...(filter.source !== undefined ? { source: filter.source } : {}),
    ...(filter.risk !== undefined ? { risk: filter.risk } : {}),
    ...(filter.access !== undefined ? { access: filter.access } : {}),
    matched,
    total
  };
}

function renderToolFilterSummary(filter: ChatToolInventoryFilter): string {
  const parts = [
    filter.query !== undefined ? `"${filter.query}"` : undefined,
    filter.source !== undefined ? `source=${filter.source}` : undefined,
    filter.risk !== undefined ? `risk=${filter.risk}` : undefined,
    filter.access !== undefined ? `access=${filter.access}` : undefined
  ].filter((part): part is string => part !== undefined);
  return parts.join(", ");
}

function normalizeToolSearch(value: string): string {
  return value.trim().toLowerCase();
}

export interface ChatCapabilityInventoryInput {
  readonly json: boolean;
  readonly workspaceRoot: string;
  readonly projectId: string;
  readonly tools: readonly ToolDefinition[];
  readonly mcpToolNames: ReadonlySet<string>;
  readonly mcpServers: readonly ChatMcpServerConfig[];
  readonly mcpNotes: readonly string[];
  readonly mcpDiagnostics?: readonly ChatMcpBridgeDiagnostic[];
  readonly learningEnabled: boolean;
  readonly rsiEnabled: boolean;
  readonly forgeEnabled: boolean;
  readonly flagshipOrgans: boolean;
  readonly subagents: readonly ChatSubAgentStatusDescriptor[];
  readonly preactionDeny: boolean;
  readonly whyAvailable: boolean;
  readonly workflow?: ChatWorkflowCockpitSummary;
  readonly color?: boolean;
  readonly width?: number;
}

export interface ChatMcpInventoryInput {
  readonly json: boolean;
  readonly workspaceRoot: string;
  readonly tools: readonly ToolDefinition[];
  readonly mcpToolNames: ReadonlySet<string>;
  readonly mcpServers: readonly ChatMcpServerConfig[];
  readonly mcpNotes: readonly string[];
  readonly mcpDiagnostics?: readonly ChatMcpBridgeDiagnostic[];
  readonly mcpOutages?: readonly ChatMcpToolOutage[];
  readonly mcpSmartRouting?: McpSmartRoutingPlan;
  readonly mcpDeferLoading?: boolean;
  readonly workflow?: ChatWorkflowCockpitSummary;
  readonly color?: boolean;
  readonly width?: number;
}

export interface ChatMcpInventory {
  readonly protocol: "omega-chat-mcp-inventory/v0";
  readonly servers: readonly ChatMcpServerInventory[];
  readonly bridgedTools: readonly string[];
  readonly notes: readonly string[];
  readonly diagnostics: readonly ChatMcpBridgeDiagnostic[];
  readonly smartRouting?: McpSmartRoutingPlan;
  readonly resources: ChatMcpCapabilityGate;
  readonly prompts: ChatMcpCapabilityGate;
  readonly sampling: ChatMcpCapabilityGate;
  readonly elicitation: ChatMcpCapabilityGate;
  readonly workflow?: ChatWorkflowCockpitSummary;
  readonly roots: { readonly workspace: string };
  readonly safety: {
    readonly autoStartsServers: false;
    readonly probesNetworkByDefault: false;
    readonly secretValuesPrinted: false;
    readonly untrustedServers: readonly string[];
  };
  readonly manage: readonly string[];
}

export interface ChatMcpServerInventory {
  readonly name: string;
  readonly transport: "stdio" | "http" | "sse" | "auto";
  readonly trusted: boolean;
  readonly enabled: boolean;
  readonly status: "configured" | "unavailable" | "disabled";
  readonly pluginId?: string;
  readonly tools: readonly string[];
  readonly outage?: ChatMcpToolOutage;
  readonly diagnostic?: {
    readonly status: ChatMcpBridgeDiagnostic["status"];
    readonly toolCount: number;
    readonly toolNames: readonly string[];
    readonly error?: string;
  };
  readonly cachedDiagnostic?: {
    readonly status: ChatMcpBridgeDiagnostic["status"];
    readonly toolCount: number;
    readonly toolNames: readonly string[];
    readonly cached: true;
    readonly error?: string;
  };
  readonly config: {
    readonly commandConfigured: boolean;
    readonly urlConfigured: boolean;
    readonly argCount: number;
    readonly envKeys: readonly string[];
    readonly headerNames: readonly string[];
    readonly authTokenEnv?: string;
  };
  readonly gates: {
    readonly toolCalls: "trusted" | "human-review";
    readonly resources: "human-review";
    readonly prompts: "human-review";
    readonly sampling: "human-review";
    readonly elicitation: "human-review";
  };
  /** W1-09 — config changes apply live in the TUI (`/mcp reconnect` re-bridges); no restart needed. */
  readonly restartRequiredAfterConfigChange: false;
  /** The real in-session re-bridge path for this server (REVIEW-19: one verb, both connection states). */
  readonly reconnect: string;
}

export interface ChatMcpCapabilityGate {
  readonly status: "not-probed" | "gated";
  readonly gate: "human-review";
  readonly reason: string;
  readonly command: string;
}

export interface ChatMcpReviewSurfaceInput extends ChatMcpInventoryInput {
  readonly kind: "resources" | "prompts";
  readonly live?: ChatMcpLiveReview;
}

export interface ChatMcpLiveReview {
  readonly command: string;
  readonly action: ChatMcpLiveAction;
  readonly servers: readonly ChatMcpLiveServerReview[];
}

export type ChatMcpLiveAction =
  | { readonly type: "list" }
  | { readonly type: "read"; readonly uri: string; readonly server?: string }
  | { readonly type: "get"; readonly name: string; readonly server?: string; readonly args?: JsonObject };

export interface ChatMcpLiveServerReview {
  readonly name: string;
  readonly transport: "stdio" | "http" | "sse" | "auto";
  readonly trusted: boolean;
  readonly status: "ok" | "unsupported" | "error";
  readonly bridgedTools: readonly string[];
  readonly gate: "human-review";
  readonly error?: string;
  readonly resources?: readonly ChatMcpLiveResourceRow[];
  readonly resourceTemplates?: readonly ChatMcpLiveResourceTemplateRow[];
  readonly resourceRead?: ChatMcpLiveResourceReadRow;
  readonly prompts?: readonly ChatMcpLivePromptRow[];
  readonly promptGet?: ChatMcpLivePromptGetRow;
  readonly counts: {
    readonly resources?: number;
    readonly resourceTemplates?: number;
    readonly contents?: number;
    readonly prompts?: number;
    readonly messages?: number;
  };
}

export interface ChatMcpLiveResourceRow {
  readonly uri: string;
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly mimeType?: string;
  readonly size?: number;
}

export interface ChatMcpLiveResourceTemplateRow {
  readonly uriTemplate: string;
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly mimeType?: string;
}

export interface ChatMcpLiveResourceReadRow {
  readonly uri: string;
  readonly contents: readonly ChatMcpLiveResourceContentRow[];
}

export interface ChatMcpLiveResourceContentRow {
  readonly uri: string;
  readonly mimeType?: string;
  readonly textPreview?: string;
  readonly textBytes?: number;
  readonly truncated?: boolean;
  readonly blobBytes?: number;
}

export interface ChatMcpLivePromptRow {
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly arguments?: readonly {
    readonly name: string;
    readonly title?: string;
    readonly description?: string;
    readonly required?: boolean;
  }[];
}

export interface ChatMcpLivePromptGetRow {
  readonly name: string;
  readonly description?: string;
  readonly messages: readonly ChatMcpLivePromptMessageRow[];
}

export interface ChatMcpLivePromptMessageRow {
  readonly role: string;
  readonly contentType?: string;
  readonly contentKeys: readonly string[];
  readonly textPreview?: string;
  readonly textBytes?: number;
  readonly truncated?: boolean;
}

export function formatCapabilityInventory(input: ChatCapabilityInventoryInput): string {
  const toolRows = input.tools.map((tool) => ({
    name: tool.name,
    source: input.mcpToolNames.has(tool.name) ? "mcp" : "builtin",
    risk: tool.annotations?.risk ?? "unspecified",
    readOnly: tool.annotations?.readOnly === true,
    destructive: tool.annotations?.destructive === true,
    description: truncateOneLine(tool.description, 96)
  }));
  const mcpInventory = buildMcpInventory({
    json: input.json,
    workspaceRoot: input.workspaceRoot,
    tools: input.tools,
    mcpToolNames: input.mcpToolNames,
    mcpServers: input.mcpServers,
    mcpNotes: input.mcpNotes,
    ...(input.mcpDiagnostics !== undefined ? { mcpDiagnostics: input.mcpDiagnostics } : {})
  });
  const capability = {
    protocol: "omega-chat-capabilities/v0",
    project: input.projectId,
    workspace: input.workspaceRoot,
    tools: {
      total: toolRows.length,
      builtin: toolRows.filter((tool) => tool.source === "builtin").length,
      mcp: toolRows.filter((tool) => tool.source === "mcp").length,
      readOnly: toolRows.filter((tool) => tool.readOnly).length,
      writesOrActs: toolRows.filter((tool) => !tool.readOnly).length,
      rows: toolRows
    },
    mcp: mcpInventory,
    apps: {
      protocol: "omega-chat-apps/v0",
      terminalChat: true,
      workspaceSandbox: true,
      mcpBridge: input.mcpServers.length > 0,
      posture: commandOnlyCapabilityPosture("builtin-chat"),
      surfaces: integrationPostureRows("apps", {
        workspaceRoot: input.workspaceRoot,
        mcpServerCount: input.mcpServers.length,
        mcpToolCount: input.mcpToolNames.size
      }),
      command: "/apps"
    },
    plugins: {
      protocol: "omega-chat-plugins/v0",
      builtinTools: true,
      projectSlashManifests: true,
      mcpToolsAfterRestart: true,
      // W1-09 — the stronger truth: `/mcp reconnect <name>` bridges MCP tools into the RUNNING session.
      mcpReconnectLive: true,
      posture: commandOnlyCapabilityPosture("builtin-chat"),
      surfaces: integrationPostureRows("plugins", {
        workspaceRoot: input.workspaceRoot,
        mcpServerCount: input.mcpServers.length,
        mcpToolCount: input.mcpToolNames.size
      }),
      command: "/plugins"
    },
    skills: {
      protocol: "omega-chat-skills/v0",
      learnedConventions: input.learningEnabled,
      toolSearch: toolRows.some((tool) => tool.name === "tool_search"),
      subagents: input.subagents.map((agent) => ({ id: agent.id, scope: agent.scope })),
      recursiveSelfImprovement: input.rsiEnabled,
      runtimeToolForge: input.forgeEnabled,
      flagshipOrgans: input.flagshipOrgans,
      posture: commandOnlyCapabilityPosture("builtin-chat"),
      surfaces: skillPostureRows({
        learningEnabled: input.learningEnabled,
        rsiEnabled: input.rsiEnabled,
        forgeEnabled: input.forgeEnabled,
        flagshipOrgans: input.flagshipOrgans,
        subagents: input.subagents,
        toolSearchEnabled: toolRows.some((tool) => tool.name === "tool_search"),
        whyAvailable: input.whyAvailable
      }),
      command: "/skills"
    },
    ...(input.workflow !== undefined ? { workflow: input.workflow } : {}),
    safety: {
      sandbox: true,
      approvalGate: true,
      preactionDeny: input.preactionDeny,
      untrustedMcp: mcpInventory.safety.untrustedServers,
      samplingRequiresHumanReview: true,
      elicitationRequiresHumanReview: true
    },
    next: ["/tools", "/mcp", "/resources", "/prompts", "/apps", "/plugins", "/skills", "/permissions"]
  };
  if (input.json) {
    return `${JSON.stringify({ capabilities: capability })}\n`;
  }
  const trusted = mcpInventory.servers.filter((server) => server.trusted).length;
  const gated = mcpInventory.servers.length - trusted;
  const s = chatStyle(input.color === true);
  const width = Math.min(input.width ?? 60, 60);
  const kw = 13;
  const nameWidth = Math.min(Math.max(0, ...toolRows.slice(0, 12).map((tool) => tool.name.length)), 22);
  const rows = toolRows.slice(0, 12).map((tool) => {
    const dot = tool.source === "mcp" ? s.accent("●") : s.muted("·");
    const mode = tool.readOnly ? s.success("read-only") : tool.destructive ? s.warn("writes/acts") : s.muted("acts");
    return `     ${dot} ${s.accent(tool.name.padEnd(nameWidth))}  ${s.muted(String(tool.source).padEnd(7))} ${s.muted(String(tool.risk).padEnd(11))} ${mode}`;
  });
  return [
    "",
    `  ${sectionRule("capabilities", width, s)}`,
    styledKv(s, "receipt", s.muted(capability.protocol), kw),
    styledKv(s, "tools", `${s.accent(String(toolRows.length))} total · ${capability.tools.readOnly} read-only · ${capability.tools.writesOrActs} writes/acts · ${capability.tools.mcp} MCP`, kw),
    styledKv(s, "mcp", `${mcpInventory.servers.length} server(s) · ${trusted} trusted · ${gated} gated/untrusted · ${s.muted("resources/prompts not probed · sampling/elicitation human-review")}`, kw),
    // REVIEW-20 — `/mcp reconnect` executes only in the interactive TUI; this line renders on both
    // surfaces, so it names where the live path exists instead of promising it everywhere.
    styledKv(s, "apps/plugins", s.muted("terminal chat + workspace sandbox · project slash manifests · MCP tools load live via /mcp reconnect <name> (interactive TUI) or at the next start"), kw),
    styledKv(s, "skills", `learning=${onOff(s, input.learningEnabled)} · tool_search=${onOff(s, capability.skills.toolSearch)} · subagents=${input.subagents.length} · rsi=${onOff(s, input.rsiEnabled)} · forge=${onOff(s, input.forgeEnabled)}`, kw),
    ...(input.workflow !== undefined ? [styledKv(s, "workflow", formatWorkflowCockpitSummary(input.workflow), kw)] : []),
    styledKv(s, "safety", `sandbox+approval ${onOff(s, true)} · preaction-deny ${onOff(s, input.preactionDeny)} · untrusted MCP: ${capability.safety.untrustedMcp.length > 0 ? s.warn(capability.safety.untrustedMcp.join(", ")) : s.muted("none")}`, kw),
    "",
    ...(rows.length > 0 ? [`    ${s.muted("sample tools")}`, ...rows] : [`    ${s.muted("sample tools: none")}`]),
    "",
    `  ${s.muted(capability.next.join("  ·  "))}`,
    ""
  ].join("\n");
}

export function formatMcpInventory(input: ChatMcpInventoryInput): string {
  const inventory = buildMcpInventory(input);
  if (input.json) {
    return `${JSON.stringify({ mcp: inventory })}\n`;
  }
  if (inventory.servers.length === 0) {
    const workflow = inventory.workflow !== undefined ? `  workflow: ${formatWorkflowCockpitSummary(inventory.workflow)}\n` : "";
    // REVIEW-20 — dual-surface truth: only the interactive TUI can bridge live; line mode loads at start.
    return "\n  No MCP servers configured. Add one:\n    omega mcp add <name> <command> [args…] [--trusted]\n    e.g. omega mcp add filesystem npx -y @modelcontextprotocol/server-filesystem /tmp\n" + workflow + "  Its tools load at the next start; in the interactive TUI, /mcp reconnect <name> bridges them live — no restart.\n\n";
  }
  const s = chatStyle(input.color === true);
  const width = Math.min(input.width ?? 60, 60);
  const nameWidth = Math.min(Math.max(...inventory.servers.map((server) => server.name.length)), 18);
  const serverRows = inventory.servers.map((server) => {
    const dot = server.trusted ? s.accent("●") : s.warn("·");
    const trust = server.trusted ? s.success("trusted") : s.warn("gated  ");
    const auth = server.config.authTokenEnv !== undefined ? ` · ${s.muted(`auth ${server.config.authTokenEnv}`)}` : "";
    const configKeys = [
      server.config.envKeys.length > 0 ? `env:${server.config.envKeys.join(",")}` : undefined,
      server.config.headerNames.length > 0 ? `headers:${server.config.headerNames.join(",")}` : undefined
    ].filter((value): value is string => value !== undefined).join(" · ");
    return `   ${dot} ${s.accent(server.name.padEnd(nameWidth))}  ${s.muted(server.transport.padEnd(5))} ${trust} ${s.muted((server.outage?.state ?? server.status).padEnd(11))} ${s.muted(`${server.tools.length} tool(s)`)}${auth}${configKeys.length > 0 ? ` · ${s.muted(configKeys)}` : ""}`;
  });
  return [
    "",
    `  ${sectionRule(`mcp servers · ${inventory.servers.length} · ${inventory.bridgedTools.length} bridged tool(s)`, width, s)}`,
    ...serverRows,
    ...inventory.servers.flatMap(({ outage }) => outage ? [`    ${s.warn(formatMcpToolOutage(outage))}`] : []),
    ...inventory.notes.map((note) => `    ${s.muted(note)}`),
    "",
    styledKv(s, "resources/prompts", `${inventory.resources.status} · ${inventory.resources.gate} · ${inventory.resources.reason}`, 19),
    styledKv(s, "sampling/elicit", `${inventory.sampling.status} · ${inventory.sampling.gate}`, 19),
    ...(inventory.smartRouting?.active === true ? [styledKv(s, "smart routing", inventory.smartRouting.receipt, 19)] : []),
    ...(inventory.workflow !== undefined ? [styledKv(s, "workflow", formatWorkflowCockpitSummary(inventory.workflow), 19)] : []),
    styledKv(s, "safety", "no server auto-start, no default network probe, configuration lists environment and header names", 19),
    `  ${s.muted(inventory.manage.join("  ·  "))}`,
    ""
  ].join("\n");
}

export function formatMcpReviewSurface(input: ChatMcpReviewSurfaceInput): string {
  const inventory = buildMcpInventory(input);
  const gate = input.kind === "resources" ? inventory.resources : inventory.prompts;
  const protocol = input.kind === "resources" ? "omega-chat-mcp-resources/v0" : "omega-chat-mcp-prompts/v0";
  const command = input.kind === "resources" ? "/resources --json" : "/prompts --json";
  const s = chatStyle(input.color === true);
  const width = Math.min(input.width ?? 60, 60);
  if (input.live !== undefined) {
    const liveCommand = input.live.command;
    const liveReview = {
      protocol,
      kind: input.kind,
      status: "live",
      gate: gate.gate,
      reason: "explicit live probe requested by operator",
      action: input.live.action,
      servers: input.live.servers,
      roots: inventory.roots,
      safety: {
        ...inventory.safety,
        probesNetworkByDefault: false,
        liveProbeExplicit: true,
        serverSuppliedMetadataPrinted: true,
        serverSuppliedContentPreviewPrinted: input.live.action.type !== "list"
      },
      source: {
        protocol: inventory.protocol,
        command: "/mcp --json"
      },
      next: [liveCommand, command, "/mcp --json", "/capabilities --json"]
    };
    if (input.json) {
      return `${JSON.stringify({ [input.kind]: liveReview })}\n`;
    }
    const label = input.kind === "resources" ? "mcp resources live probe" : "mcp prompts live probe";
    const liveNameWidth = Math.min(Math.max(0, ...input.live.servers.map((server) => server.name.length)), 18);
    const serverRows = input.live.servers.flatMap((server) => {
      const dot = server.trusted ? s.accent("●") : s.warn("·");
      const trust = server.trusted ? s.success("trusted") : s.warn("gated  ");
      const counts = input.live?.action.type === "read"
        ? `${server.counts.contents ?? 0} content block(s)`
        : input.live?.action.type === "get"
          ? `${server.counts.messages ?? 0} message(s)`
          : input.kind === "resources"
        ? `${server.counts.resources ?? 0} resource(s), ${server.counts.resourceTemplates ?? 0} template(s)`
        : `${server.counts.prompts ?? 0} prompt(s)`;
      const detail = server.status === "error" && server.error !== undefined ? ` · ${s.danger(server.error)}` : "";
      const rows = [
        `   ${dot} ${s.accent(server.name.padEnd(liveNameWidth))}  ${s.muted(server.transport.padEnd(5))} ${trust} ${s.muted(server.status.padEnd(11))} ${s.muted(counts)}${detail}`
      ];
      if (Array.isArray(server.prompts) && server.prompts.length > 0) {
        for (const p of server.prompts.slice(0, 20)) {
          const desc = p.description ? ` — ${p.description.slice(0, 80)}` : "";
          rows.push(`      · prompt ${p.name}${desc}`);
        }
      }
      if (Array.isArray(server.resources) && server.resources.length > 0) {
        for (const r of server.resources.slice(0, 20)) {
          const labelPart = r.name && r.name !== r.uri ? `${r.name} (${r.uri})` : r.uri;
          const desc = r.description ? ` — ${r.description.slice(0, 80)}` : "";
          rows.push(`      · resource ${labelPart}${desc}`);
        }
      }
      if (Array.isArray(server.resourceTemplates) && server.resourceTemplates.length > 0) {
        for (const t of server.resourceTemplates.slice(0, 10)) {
          const desc = t.description ? ` — ${t.description.slice(0, 80)}` : "";
          rows.push(`      · template ${t.name} (${t.uriTemplate})${desc}`);
        }
      }
      if (server.resourceRead !== undefined) {
        for (const block of server.resourceRead.contents.slice(0, 10)) {
          const preview = block.textPreview !== undefined
            ? block.textPreview.slice(0, 400)
            : block.blobBytes !== undefined
              ? `[binary ${block.blobBytes} bytes]`
              : "[empty]";
          rows.push(`      · ${block.uri}${block.mimeType ? ` (${block.mimeType})` : ""}: ${preview}`);
        }
      }
      if (server.promptGet !== undefined) {
        for (const msg of server.promptGet.messages.slice(0, 10)) {
          const preview = (msg as { readonly textPreview?: string }).textPreview;
          rows.push(`      · [${msg.role}] ${preview !== undefined ? preview.slice(0, 400) : msg.contentKeys.join(", ")}`);
        }
      }
      return rows;
    });
    const actionSummary = input.live.action.type === "read"
      ? `read ${input.live.action.uri}${input.live.action.server !== undefined ? ` from ${input.live.action.server}` : ""}`
      : input.live.action.type === "get"
        ? `get ${input.live.action.name}${input.live.action.server !== undefined ? ` from ${input.live.action.server}` : ""}`
        : "list metadata";
    return [
      "",
      `  ${sectionRule(`${label} · ${input.live.servers.length} server(s)`, width, s)}`,
      styledKv(s, "receipt", s.muted(protocol), 11),
      styledKv(s, "status", `live · ${s.warn("human-review")}`, 11),
      styledKv(s, "action", actionSummary, 11),
      "",
      ...(serverRows.length > 0 ? serverRows : [`    ${s.muted("servers: none yet — add one with /mcp add to give Omega extra tools (optional)")}`]),
      "",
      styledKv(s, "safety", s.muted("explicit live probe · no default probe · no configured secret values printed · previews capped"), 11),
      `  ${s.muted(liveReview.next.join("  ·  "))}`,
      ""
    ].join("\n");
  }
  const review = {
    protocol,
    kind: input.kind,
    status: gate.status,
    gate: gate.gate,
    reason: gate.reason,
    servers: inventory.servers.map((server) => ({
      name: server.name,
      transport: server.transport,
      trusted: server.trusted,
      status: server.status,
      bridgedTools: server.tools,
      gate: input.kind === "resources" ? server.gates.resources : server.gates.prompts,
      restartRequiredAfterConfigChange: server.restartRequiredAfterConfigChange,
      reconnect: server.reconnect
    })),
    roots: inventory.roots,
    safety: inventory.safety,
    source: {
      protocol: inventory.protocol,
      command: "/mcp --json"
    },
    next: [command, "/mcp --json", "/capabilities --json"]
  };
  if (input.json) {
    return `${JSON.stringify({ [input.kind]: review })}\n`;
  }
  const label = input.kind === "resources" ? "mcp resources" : "mcp prompts";
  const nameWidth = Math.min(Math.max(0, ...review.servers.map((server) => server.name.length)), 18);
  const serverRows = review.servers.map((server) => {
    const dot = server.trusted ? s.accent("●") : s.warn("·");
    const trust = server.trusted ? s.success("trusted") : s.warn("gated  ");
    return `   ${dot} ${s.accent(server.name.padEnd(nameWidth))}  ${s.muted(server.transport.padEnd(5))} ${trust} ${s.muted(server.status.padEnd(11))} ${s.muted(`${server.gate} · ${server.bridgedTools.length} bridged tool(s)`)}`;
  });
  return [
    "",
    `  ${sectionRule(`${label} · ${review.servers.length} server(s)`, width, s)}`,
    styledKv(s, "receipt", s.muted(protocol), 11),
    styledKv(s, "status", `${review.status} · ${review.gate}`, 11),
    styledKv(s, "reason", s.muted(review.reason), 11),
    "",
    ...(serverRows.length > 0 ? serverRows : [`    ${s.muted("servers: none yet — add one with /mcp add to give Omega extra tools (optional)")}`]),
    "",
    styledKv(s, "safety", s.muted("no server auto-start · no default network probe · configuration lists environment and header names"), 11),
    `  ${s.muted(review.next.join("  ·  "))}`,
    ""
  ].join("\n");
}

export function buildMcpInventory(input: Omit<ChatMcpInventoryInput, "json"> & { readonly json?: boolean }): ChatMcpInventory {
  const outages = new Map(input.mcpOutages?.map((outage) => [outage.server, outage]));
  const withheld = new Set([...outages.values()].flatMap(({ withheldTools }) => withheldTools));
  const toolNames = [...input.mcpToolNames].filter((name) => !withheld.has(name)).sort();
  const servers = input.mcpServers.map((server): ChatMcpServerInventory => {
    const enabled = server.enabled !== false;
    const outage = enabled ? outages.get(server.name) : undefined;
    const diagnostic = input.mcpDiagnostics?.find((entry) => entry.name === server.name);
    const status = !enabled
      ? "disabled" as const
      : diagnostic !== undefined
        ? diagnostic.status === "unavailable" ? "unavailable" as const : "configured" as const
        : input.mcpNotes.some((note) => note.includes(`MCP server '${server.name}' unavailable`)) ? "unavailable" as const : "configured" as const;
    const envKeys = Object.keys(server.env ?? {}).sort();
    const headerNames = Object.keys(server.headers ?? {}).sort();
    const trusted = server.trusted === true;
    const serverTools = !enabled
      ? []
      : diagnostic !== undefined
        ? diagnostic.toolNames.filter((name) => !outage?.withheldTools.includes(name)).sort()
        // REVIEW-23 — live tool names carry core's NORMALIZED prefix (server "café" → `caf__*`),
        // so the fallback match must normalize too or exotic server names count zero tools.
        : toolNames.filter((tool) => tool.startsWith(mcpServerToolPrefix(server.name)));
    return {
      name: server.name,
      transport: server.url !== undefined ? (server.transport === "sse" || server.transport === "auto" ? server.transport : "http") : "stdio",
      trusted,
      enabled,
      status,
      ...(server.pluginId !== undefined ? { pluginId: server.pluginId } : {}),
      tools: serverTools,
      ...(outage === undefined ? {} : { outage }),
      ...(!enabled && diagnostic !== undefined ? {
        cachedDiagnostic: {
          status: diagnostic.status,
          toolCount: diagnostic.toolCount,
          toolNames: diagnostic.toolNames,
          cached: true as const,
          ...(diagnostic.error !== undefined ? { error: diagnostic.error } : {})
        }
      } : {}),
      ...(enabled && diagnostic !== undefined ? {
        diagnostic: {
          status: diagnostic.status,
          toolCount: diagnostic.toolCount,
          toolNames: diagnostic.toolNames,
          ...(diagnostic.error !== undefined ? { error: diagnostic.error } : {})
        }
      } : {}),
      config: {
        commandConfigured: server.command !== undefined,
        urlConfigured: server.url !== undefined,
        argCount: server.args?.length ?? 0,
        envKeys,
        headerNames,
        ...(server.authTokenEnv !== undefined ? { authTokenEnv: server.authTokenEnv } : {})
      },
      gates: {
        toolCalls: trusted ? "trusted" : "human-review",
        resources: "human-review",
        prompts: "human-review",
        sampling: "human-review",
        elicitation: "human-review"
      },
      // W1-09 — config changes apply live, no restart. REVIEW-19 (behavior landed with W2-06):
      // the TUI's `/mcp reconnect <name>` now tears an ALREADY-CONNECTED server down and
      // re-bridges it from current disk config, so ONE verb honestly covers both connection
      // states — the disable→enable dance is no longer the advertised path.
      restartRequiredAfterConfigChange: false,
      reconnect: `/mcp reconnect ${server.name} re-applies config live — loads it if unloaded, tears down + re-bridges if connected; no restart`
    };
  });
  const computedSmartRouting = input.mcpSmartRouting ?? (
    toolNames.length > 0
      ? computeMcpSmartRoutingPlan({
          mcpTools: input.tools.filter((tool) => input.mcpToolNames.has(tool.name) && !withheld.has(tool.name)),
          servers: input.mcpServers,
          ...(input.mcpDeferLoading !== undefined ? { configDeferLoading: input.mcpDeferLoading } : {}),
          hasToolSearch: input.tools.some((tool) => tool.name === "tool_search")
        })
      : undefined
  );
  return {
    protocol: "omega-chat-mcp-inventory/v0",
    servers,
    bridgedTools: toolNames,
    notes: [...input.mcpNotes],
    diagnostics: input.mcpDiagnostics ?? [],
    ...(computedSmartRouting?.active === true ? { smartRouting: computedSmartRouting } : {}),
    resources: {
      status: "not-probed",
      gate: "human-review",
      reason: "not probed by default; use /resources --live --json for an explicit reviewed list",
      command: "/resources --json"
    },
    prompts: {
      status: "not-probed",
      gate: "human-review",
      reason: "not probed by default; use /prompts --live --json for an explicit reviewed list",
      command: "/prompts --json"
    },
    sampling: {
      status: "gated",
      gate: "human-review",
      reason: "MCP sampling lets servers request model calls and must stay human-reviewed",
      command: "/capabilities --json"
    },
    elicitation: {
      status: "gated",
      gate: "human-review",
      reason: "MCP elicitation asks the operator for structured input and must stay human-reviewed",
      command: "/capabilities --json"
    },
    ...(input.workflow !== undefined ? { workflow: input.workflow } : {}),
    roots: { workspace: input.workspaceRoot },
    safety: {
      autoStartsServers: false,
      probesNetworkByDefault: false,
      secretValuesPrinted: false,
      untrustedServers: servers.filter((server) => !server.trusted).map((server) => server.name)
    },
    // W1-09 — every advertised command executes for real; management leads with the
    // non-destructive verbs (enable/disable keep config). REVIEW-20 — reconnect is scoped to the
    // surface where it exists: only the interactive TUI re-bridges live.
    manage: ["omega mcp list --json", "omega mcp add <name> <command>", "omega mcp enable|disable <name>", "/mcp reconnect <name> (interactive TUI)"]
  };
}

export interface ChatAutonomyStatusInput {
  readonly json: boolean;
  readonly workspaceRoot: string;
  readonly projectId: string;
  readonly model: string;
  readonly providerId: string;
  readonly toolCount: number;
  readonly mcpToolCount: number;
  readonly learningEnabled: boolean;
  readonly rsiEnabled: boolean;
  readonly flagshipOrgans: boolean;
  readonly forgeEnabled: boolean;
  readonly preactionDeny: boolean;
  readonly sandboxDeniedCommands: readonly string[];
  readonly sandboxForbiddenPaths: readonly string[];
  readonly sentinel: SentinelStatus;
  readonly workflow?: ChatWorkflowCockpitSummary;
}

export function formatAutonomyStatus(input: ChatAutonomyStatusInput): string {
  const safety = {
    sandbox: true,
    denylistedCommands: [...input.sandboxDeniedCommands],
    forbiddenPaths: [...input.sandboxForbiddenPaths],
    approvalGate: "high/critical shell, interactive file diff, irreversible delete",
    preactionDeny: input.preactionDeny,
    sentinel: {
      level: input.sentinel.level,
      summary: input.sentinel.summary
    }
  };
  const organs = {
    governedMemory: true,
    projectLearning: input.learningEnabled,
    recallStrip: true,
    toolSearch: true,
    societyDelegation: true,
    mcpBridge: input.mcpToolCount > 0,
    flagshipContextCuriositySkill: input.flagshipOrgans,
    recursiveSelfImprovement: input.rsiEnabled,
    executableToolForge: input.forgeEnabled
  };
  if (input.json) {
    return `${JSON.stringify({
      autonomy: {
        model: input.model,
        provider: input.providerId,
        project: input.projectId,
        workspace: input.workspaceRoot,
        tools: { total: input.toolCount, viaMcp: input.mcpToolCount },
        organs,
        ...(input.workflow !== undefined ? { workflow: input.workflow } : {}),
        safety
      }
    })}\n`;
  }
  return [
    "",
    "  autonomy surface:",
    `    model/provider : ${input.model} / ${input.providerId}`,
    `    project        : ${input.projectId}`,
    `    workspace      : ${input.workspaceRoot}`,
    `    tools          : ${input.toolCount} available (${input.mcpToolCount} via MCP) · tool_search enabled`,
    `    memory/learn   : governed project memory ${input.learningEnabled ? "on" : "off"} · recall strip on`,
    "    society        : delegate_to_society tool on · /delegate researcher|coder available",
    `    organs         : flagship=${input.flagshipOrgans ? "on" : "off"} · rsi=${input.rsiEnabled ? "on" : "off"} · forge=${input.forgeEnabled ? "on" : "off"}`,
    ...(input.workflow !== undefined ? [`    workflow       : ${formatWorkflowCockpitSummary(input.workflow)}`] : []),
    `    safety         : sandbox on · gate on · preaction-deny=${input.preactionDeny ? "on" : "off"}`,
    `    sentinel       : ${input.sentinel.level} · ${input.sentinel.summary}`,
    ""
  ].join("\n");
}

export interface ChatHealthSnapshotInput {
  readonly sessionId: string;
  readonly projectId: string;
  readonly workspaceRoot: string;
  readonly model: string;
  readonly providerId: string;
  readonly turn: number;
  readonly historyMessages: number;
  readonly cost: { readonly inputTokens: number; readonly outputTokens: number; readonly usd: number; readonly priced: boolean; readonly unpricedReasons?: readonly string[] };
  readonly sentinel: SentinelStatus;
  readonly backgroundTasks: readonly ChatStatusBackgroundTask[];
  readonly tools: readonly ToolDefinition[];
  readonly mcpToolNames: ReadonlySet<string>;
  readonly mcpConfigured: number;
  readonly mcpWarnings: readonly string[];
  readonly memoryStore: string;
  readonly sessionStore: string;
  readonly setupConfigured: boolean;
  readonly preactionDeny: boolean;
  readonly lastRunId: string | undefined;
  readonly lastTraceEvents: number;
  readonly shellReadinessFailure?: ChatShellReadinessFailure;
  readonly realtime?: {
    readonly serverUrl?: string;
    readonly serverSource: "explicit" | "personal-process" | "attachment" | "none";
    readonly attachedSessionId?: string;
    readonly personalProcessStatus?: string;
    readonly activeRealtimeSessions?: number;
    readonly notificationReceiptStatus?: string;
    readonly liveProbeCommand: string;
  };
}

export interface ChatHealthSnapshot {
  readonly protocol: "omega-chat-health/v0";
  readonly healthId: string;
  readonly status: "ok" | "needs-attention" | "blocked";
  readonly issues: readonly string[];
  readonly session: {
    readonly id: string;
    readonly project: string;
    readonly workspace: string;
  };
  readonly model: {
    readonly model: string;
    readonly provider: string;
  };
  readonly context: {
    readonly turns: number;
    readonly historyMessages: number;
  };
  readonly cost: {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly priced: boolean;
    readonly usd?: number;
    /** Why no turn had a USD figure (`billed by your plan, not per token`, ...), when none had one. */
    readonly reason?: string;
  };
  readonly sentinel: {
    readonly level: SentinelStatus["level"];
    readonly summary: string;
    readonly repeatStreak: number;
    readonly stallStreak: number;
    readonly totalTokens: number;
    readonly totalCostUsd: number;
  };
  readonly trace: {
    readonly lastRunId?: string;
    readonly lastTraceEvents: number;
  };
  readonly tools: {
    readonly total: number;
    readonly readOnly: number;
    readonly mcp: number;
    readonly mcpConfigured: number;
    readonly mcpWarnings: number;
  };
  readonly memory: {
    readonly store: string;
    readonly sessionStore: string;
  };
  readonly setup: {
    readonly configured: boolean;
  };
  readonly permissions: {
    readonly sandbox: true;
    readonly approvalGate: true;
    readonly preactionDeny: boolean;
  };
  readonly shell?: {
    readonly available: boolean;
    readonly reason: string;
    readonly recordedAt: string;
    readonly hint: string;
  };
  readonly backgroundTasks: {
    readonly running: number;
    readonly done: number;
    readonly failed: number;
    readonly stale: number;
    readonly cancelled: number;
    readonly total: number;
  };
  readonly realtime: {
    readonly serverSource: "explicit" | "personal-process" | "attachment" | "none";
    readonly serverUrl?: string;
    readonly attachedSessionId?: string;
    readonly personalProcessStatus?: string;
    readonly activeRealtimeSessions?: number;
    readonly notificationReceiptStatus?: string;
    readonly liveProbeCommand: string;
  };
}

export interface ChatShellReadinessFailure {
  readonly reason: string;
  readonly recordedAt: string;
  readonly hint: string;
}

export function buildChatHealthSnapshot(input: ChatHealthSnapshotInput): ChatHealthSnapshot {
  const backgroundTasks = backgroundTaskCounts(input.backgroundTasks);
  const readOnlyTools = input.tools.filter((tool) => tool.annotations?.readOnly === true).length;
  const issues: string[] = [];
  if (input.tools.length === 0) {
    issues.push("no governed tools registered");
  }
  if (input.mcpWarnings.length > 0) {
    issues.push(`${input.mcpWarnings.length} MCP warning(s)`);
  }
  if (input.sentinel.level === "warn" || input.sentinel.level === "alert") {
    issues.push(`sentinel ${input.sentinel.level}: ${input.sentinel.summary}`);
  }
  if (backgroundTasks.failed > 0) {
    issues.push(`${backgroundTasks.failed} failed background task(s)`);
  }
  if (backgroundTasks.stale > 0) {
    issues.push(`${backgroundTasks.stale} stale background task(s)`);
  }
  if (input.shellReadinessFailure !== undefined) {
    issues.push(`shell degraded: ${input.shellReadinessFailure.reason}`);
  }
  const status = input.tools.length === 0
    ? "blocked"
    : issues.length > 0
      ? "needs-attention"
      : "ok";
  const healthId = `${input.sessionId}:${input.turn}:${input.historyMessages}:${input.lastRunId ?? "none"}`;
  return {
    protocol: "omega-chat-health/v0",
    healthId,
    status,
    issues,
    session: {
      id: input.sessionId,
      project: input.projectId,
      workspace: input.workspaceRoot
    },
    model: {
      model: input.model,
      provider: input.providerId
    },
    context: {
      turns: input.turn,
      historyMessages: input.historyMessages
    },
    cost: {
      inputTokens: input.cost.inputTokens,
      outputTokens: input.cost.outputTokens,
      priced: input.cost.priced,
      ...(input.cost.priced ? { usd: Number(input.cost.usd.toFixed(4)) } : {}),
      ...(!input.cost.priced && (input.cost.unpricedReasons?.length ?? 0) > 0 ? { reason: input.cost.unpricedReasons!.join("; ") } : {})
    },
    sentinel: {
      level: input.sentinel.level,
      summary: input.sentinel.summary,
      repeatStreak: input.sentinel.repeatStreak,
      stallStreak: input.sentinel.stallStreak,
      totalTokens: input.sentinel.totalTokens,
      totalCostUsd: Number(input.sentinel.totalCostUsd.toFixed(6))
    },
    trace: {
      ...(input.lastRunId !== undefined ? { lastRunId: input.lastRunId } : {}),
      lastTraceEvents: input.lastTraceEvents
    },
    tools: {
      total: input.tools.length,
      readOnly: readOnlyTools,
      mcp: input.mcpToolNames.size,
      mcpConfigured: input.mcpConfigured,
      mcpWarnings: input.mcpWarnings.length
    },
    memory: {
      store: input.memoryStore,
      sessionStore: input.sessionStore
    },
    setup: {
      configured: input.setupConfigured
    },
    permissions: {
      sandbox: true,
      approvalGate: true,
      preactionDeny: input.preactionDeny
    },
    ...(input.shellReadinessFailure !== undefined
      ? {
          shell: {
            available: false,
            reason: input.shellReadinessFailure.reason,
            recordedAt: input.shellReadinessFailure.recordedAt,
            hint: input.shellReadinessFailure.hint
          }
        }
      : {}),
    backgroundTasks,
    realtime: {
      serverSource: input.realtime?.serverSource ?? "none",
      ...(input.realtime?.serverUrl !== undefined ? { serverUrl: input.realtime.serverUrl } : {}),
      ...(input.realtime?.attachedSessionId !== undefined ? { attachedSessionId: input.realtime.attachedSessionId } : {}),
      ...(input.realtime?.personalProcessStatus !== undefined ? { personalProcessStatus: input.realtime.personalProcessStatus } : {}),
      ...(input.realtime?.activeRealtimeSessions !== undefined ? { activeRealtimeSessions: input.realtime.activeRealtimeSessions } : {}),
      ...(input.realtime?.notificationReceiptStatus !== undefined ? { notificationReceiptStatus: input.realtime.notificationReceiptStatus } : {}),
      liveProbeCommand: input.realtime?.liveProbeCommand ?? "/realtime --live"
    }
  };
}

export function formatHealthStatus(health: ChatHealthSnapshot, json: boolean): string {
  if (json) {
    return `${JSON.stringify({ health, sharedHealth: buildChatSharedHealthRef(health) })}\n`;
  }
  const cost = `${health.cost.inputTokens} tok in · ${health.cost.outputTokens} out` +
    (health.cost.priced && health.cost.usd !== undefined ? ` · ~$${health.cost.usd.toFixed(2)}` : ` · ${health.cost.reason ?? "price unknown"}`);
  const issues = health.issues.length > 0
    ? health.issues.map((issue) => `      - ${issue}`).join("\n")
    : "      none";
  const realtime = [
    `source=${health.realtime.serverSource}`,
    health.realtime.activeRealtimeSessions !== undefined ? `active=${health.realtime.activeRealtimeSessions}` : undefined,
    health.realtime.notificationReceiptStatus !== undefined ? `notifications=${health.realtime.notificationReceiptStatus}` : undefined,
    `live=${health.realtime.liveProbeCommand}`
  ].filter((value): value is string => value !== undefined).join(" · ");
  return [
    "",
    "  health:",
    `    id              : ${health.healthId}`,
    `    status          : ${health.status}`,
    `    session/project : ${health.session.id} / ${health.session.project}`,
    `    model/provider  : ${health.model.model} / ${health.model.provider}`,
    `    context         : ${health.context.turns} turn(s), ${health.context.historyMessages} message(s)`,
    `    cost            : ${cost}`,
    `    sentinel        : ${health.sentinel.level} · ${health.sentinel.summary}`,
    `    trace           : ${health.trace.lastRunId ?? "none"} · ${health.trace.lastTraceEvents} event(s)`,
    `    tools/MCP       : ${health.tools.total} tool(s), ${health.tools.mcp} MCP · ${health.tools.mcpWarnings} warning(s)`,
    `    memory/session  : ${health.memory.store} · ${health.memory.sessionStore}`,
    `    background      : ${health.backgroundTasks.running} running · ${health.backgroundTasks.done} done · ${health.backgroundTasks.failed} failed · ${health.backgroundTasks.stale} stale · ${health.backgroundTasks.cancelled} cancelled`,
    `    realtime        : ${realtime}`,
    `    permissions     : sandbox+approval on · preaction-deny ${health.permissions.preactionDeny ? "on" : "off"}`,
    ...(health.shell !== undefined && !health.shell.available
      ? [
          `    shell           : degraded · ${health.shell.reason}`,
          `    shell recovery  : ${health.shell.hint}`
        ]
      : []),
    "    issues:",
    issues,
    "    next            : /doctor --json · /debug --json · /why --json · /realtime --json",
    ""
  ].join("\n");
}

export interface ChatFrameworkStatusInput {
  readonly json: boolean;
  readonly workspaceRoot: string;
  readonly projectId: string;
  readonly sessionId: string;
  readonly model: string;
  readonly providerId: string;
  readonly learningEnabled: boolean;
  readonly rsiEnabled: boolean;
  readonly flagshipOrgans: boolean;
  readonly forgeEnabled: boolean;
  readonly preactionDeny: boolean;
  readonly toolCount: number;
  readonly mcpToolCount: number;
  readonly memoryStore: string;
  readonly sessionStore: string;
  readonly backgroundTasks: readonly ChatStatusBackgroundTask[];
  /** Local society lane counts. Absent ⇒ the society line renders exactly as before. */
  readonly societyLanes?: SocietyLaneTreeSummary;
  readonly sentinel: SentinelStatus;
  readonly lastRunId: string | undefined;
  readonly lastTraceEvents: number;
  readonly setupConfigured: boolean;
  readonly setupPolicy?: {
    readonly mcpPolicy?: string;
    readonly subagentPolicy?: string;
    readonly realtimePolicy?: string;
    readonly notificationPolicy?: string;
    readonly smokePreference?: string;
    readonly sandboxRoots?: readonly string[];
    readonly verification?: readonly string[];
  };
  readonly mcpConfigured: number;
  readonly health?: ChatHealthSnapshot;
  readonly workflow?: ChatWorkflowCockpitSummary;
  readonly realtime?: {
    readonly serverUrl?: string;
    readonly serverSource: "explicit" | "personal-process" | "attachment" | "none";
    readonly attachedSessionId?: string;
    readonly personalProcessStatus?: string;
    readonly activeRealtimeSessions?: number;
    readonly notificationReceiptStatus?: string;
    readonly liveProbeCommand: string;
  };
}

export type ChatFrameworkSurfaceAuditGroupStatus =
  | "ready"
  | "available"
  | "discoverable"
  | "needs-setup"
  | "tightened";
export type ChatFrameworkSurfaceAuditWiringStatus = "wired" | "partial" | "missing";
export type ChatFrameworkSurfaceAuditSessionStatus = "ready" | "needs-action";

export interface ChatFrameworkSurfaceAuditGroup {
  readonly id: string;
  readonly label: string;
  readonly status: ChatFrameworkSurfaceAuditGroupStatus;
  readonly wired: boolean;
  readonly inspectionCommands: readonly string[];
  readonly workflowCommands: readonly string[];
  readonly workflowCommandPolicy: ChatRouteCommandPolicy;
  readonly setupCommandReference?: ChatSetupCommandReference;
  readonly evidence: readonly string[];
}

export interface ChatFrameworkSurfaceAudit {
  readonly protocol: "omega-chat-framework-surface-audit/v0";
  readonly status: "wired" | "needs-action";
  readonly wiringStatus: ChatFrameworkSurfaceAuditWiringStatus;
  readonly sessionStatus: ChatFrameworkSurfaceAuditSessionStatus;
  readonly coverage: {
    readonly wired: number;
    readonly total: number;
    readonly ready: number;
    readonly available: number;
    readonly needsAction: number;
  };
  readonly wiring: {
    readonly wired: number;
    readonly missing: number;
    readonly total: number;
    readonly allWired: boolean;
  };
  readonly sessionReadiness: {
    readonly ready: number;
    readonly available: number;
    readonly needsAction: number;
    readonly blockers: readonly string[];
  };
  readonly bridgeCoverage: ChatM1RouteBridgeCoverage;
  readonly groups: readonly ChatFrameworkSurfaceAuditGroup[];
  readonly safety: {
    readonly auditOnly: true;
    readonly runsCommands: false;
    readonly writes: false;
    readonly startsServer: false;
    readonly readsSecrets: false;
    readonly liveNetwork: false;
    readonly modelTurn: false;
  };
  readonly next: readonly string[];
  readonly summary: string;
}

export interface ChatFrameworkReleaseComponent extends ChatM1ComponentRelease {
  readonly surfaceStatus: ChatFrameworkSurfaceAuditGroupStatus;
}

export interface ChatFrameworkReleaseManifest extends Omit<ChatM1ComponentReleaseManifest, "components" | "sourceCommand"> {
  readonly sourceCommand: "/framework --json";
  readonly surfaceAuditProtocol: ChatFrameworkSurfaceAudit["protocol"];
  readonly components: readonly ChatFrameworkReleaseComponent[];
  readonly summary: string;
}

export function formatFrameworkStatus(input: ChatFrameworkStatusInput): string {
  const background = backgroundTaskCounts(input.backgroundTasks);
  // Society LANES are distinct from background lanes: they live and die inside one society run and are
  // not independently resumable, so they are reported alongside `bg:` rather than folded into it.
  const laneLine = input.societyLanes === undefined ? "" : formatSocietyLaneTreeLine(input.societyLanes);
  const societyLanes = laneLine.length > 0 ? ` · lanes: ${laneLine}` : "";
  const surfaceAudit = buildFrameworkSurfaceAudit(input);
  const release = buildFrameworkReleaseManifest(surfaceAudit);
  const framework = {
    session: {
      id: input.sessionId,
      project: input.projectId,
      workspace: input.workspaceRoot
    },
    model: {
      model: input.model,
      provider: input.providerId
    },
    memory: {
      store: input.memoryStore,
      sessionStore: input.sessionStore,
      projectMemory: true,
      learning: input.learningEnabled,
      transparency: ["/memory", "/learned", "/audit", "/rollback"]
    },
    tools: {
      total: input.toolCount,
      viaMcp: input.mcpToolCount,
      discovery: "tool_search",
      mcpConfigured: input.mcpConfigured
    },
    society: {
      delegateTool: true,
      manualLanes: ["researcher", "coder"],
      background,
      ...(input.societyLanes !== undefined ? { lanes: input.societyLanes } : {})
    },
    reliability: {
      sentinel: {
        level: input.sentinel.level,
        summary: input.sentinel.summary,
        repeatStreak: input.sentinel.repeatStreak,
        stallStreak: input.sentinel.stallStreak
      },
      trace: {
        lastRunId: input.lastRunId,
        lastTraceEvents: input.lastTraceEvents
      },
      recovery: "transient retry",
      contextRot: "enabled"
    },
    runtimeOrgans: {
      flagshipContextCuriositySkill: input.flagshipOrgans,
      recursiveSelfImprovement: input.rsiEnabled,
      executableToolForge: input.forgeEnabled
    },
    realtime: {
      terminalStreaming: true,
      remoteRealtime: "explicit-server-only-via-omega-realtime-or-serve",
      notifications: "receipt-only-in-chat; external watcher must be started explicitly outside the status receipt",
      chatServerAttached: false,
      serverUrl: input.realtime?.serverUrl,
      serverSource: input.realtime?.serverSource ?? "none",
      attachedSessionId: input.realtime?.attachedSessionId,
      personalProcessStatus: input.realtime?.personalProcessStatus,
      activeRealtimeSessions: input.realtime?.activeRealtimeSessions,
      notificationReceiptStatus: input.realtime?.notificationReceiptStatus,
      liveProbeCommand: input.realtime?.liveProbeCommand ?? "/realtime --live"
    },
    onboarding: {
      setupConfigured: input.setupConfigured,
      setupCommand: "/setup",
      setupNextCommand: "/setup next --json",
      setupProgressCommand: "/setup progress --json",
      setupVerifyCommand: "/setup verify --json",
      policy: {
        mcp: input.setupPolicy?.mcpPolicy,
        subagents: input.setupPolicy?.subagentPolicy,
        realtime: input.setupPolicy?.realtimePolicy,
        notifications: input.setupPolicy?.notificationPolicy,
        smoke: input.setupPolicy?.smokePreference,
        sandboxRootCount: input.setupPolicy?.sandboxRoots?.length ?? 0,
        verification: input.setupPolicy?.verification ?? []
      }
    },
    safety: {
      sandbox: true,
      approvalGate: true,
      preactionDeny: input.preactionDeny
    },
    release,
    surfaceAudit,
    ...(input.workflow !== undefined ? { workflow: input.workflow } : {}),
    ...(input.health !== undefined ? {
      health: input.health,
      sharedHealth: buildChatSharedHealthRef(input.health)
    } : {})
  };
  if (input.json) {
    return `${JSON.stringify({ framework })}\n`;
  }
  const trace = input.lastRunId !== undefined ? `${input.lastRunId}/${input.lastTraceEvents} event(s)` : `none/${input.lastTraceEvents} event(s)`;
  const realtimeServer = input.realtime?.serverUrl !== undefined
    ? ` · server ${input.realtime.serverUrl}`
    : "";
  const realtimeSessions = input.realtime?.activeRealtimeSessions !== undefined
    ? ` · active realtime ${input.realtime.activeRealtimeSessions}`
    : "";
  const realtimeAttachment = input.realtime?.attachedSessionId !== undefined
    ? ` · attached ${input.realtime.attachedSessionId}`
    : "";
  const notificationReceipt = input.realtime?.notificationReceiptStatus !== undefined
    ? ` · notification receipts ${input.realtime.notificationReceiptStatus}`
    : "";
  const setupPolicy = [
    input.setupPolicy?.mcpPolicy !== undefined ? `mcp ${input.setupPolicy.mcpPolicy}` : undefined,
    input.setupPolicy?.subagentPolicy !== undefined ? `team ${input.setupPolicy.subagentPolicy}` : undefined,
    input.setupPolicy?.realtimePolicy !== undefined ? `realtime ${input.setupPolicy.realtimePolicy}` : undefined,
    input.setupPolicy?.notificationPolicy !== undefined ? `notifications ${input.setupPolicy.notificationPolicy}` : undefined,
    input.setupPolicy?.smokePreference !== undefined ? `smoke ${input.setupPolicy.smokePreference}` : undefined,
    input.setupPolicy?.sandboxRoots !== undefined ? `sandbox roots ${input.setupPolicy.sandboxRoots.length}` : undefined
  ].filter((value): value is string => value !== undefined);
  const setupPolicyLine = setupPolicy.length > 0 ? ` · ${setupPolicy.join(" · ")}` : "";
  const routeCommandPolicy = summarizeFrameworkRouteCommandPolicies(surfaceAudit.groups);
  return [
    "",
    "  framework plane:",
    `    identity       : ${input.sessionId} · project ${input.projectId}`,
    `    release        : ${release.releaseLabel} · ${release.phase} v${release.version} · ${release.status} · ${release.coverage.versioned}/${release.coverage.total} versioned`,
    `    model/provider : ${input.model} / ${input.providerId}`,
    `    memory         : project memory on · learning ${input.learningEnabled ? "on" : "off"} · store ${input.memoryStore} · /memory /learned /audit /rollback`,
    `    tools/MCP      : ${input.toolCount} tools · ${input.mcpToolCount} MCP bridged · tool_search on · ${input.mcpConfigured} configured`,
    `    society        : delegate_to_society on · researcher/coder lanes · bg: ${background.running} running, ${background.stale} stale, ${background.done} done, ${background.failed} failed, ${background.cancelled} cancelled${societyLanes}`,
    `    reliability    : sentinel ${input.sentinel.level} · trace ${trace} · context-rot on · retries on`,
    ...(input.health !== undefined ? [`    health         : ${input.health.status} · ${input.health.healthId}`] : []),
    `    realtime       : terminal streaming on · ${input.realtime?.liveProbeCommand ?? "/realtime --live"} for live status${realtimeServer}${realtimeAttachment}${realtimeSessions}${notificationReceipt} · notification delivery is receipt-only in chat`,
    `    surfaces       : ${surfaceAudit.coverage.wired}/${surfaceAudit.coverage.total} wired · ${surfaceAudit.coverage.ready} ready · ${surfaceAudit.coverage.available} available · ${surfaceAudit.coverage.needsAction} needs action`,
    `    surface wiring : ${surfaceAudit.wiringStatus} (${surfaceAudit.wiring.wired}/${surfaceAudit.wiring.total} wired, ${surfaceAudit.wiring.missing} missing) · session ${surfaceAudit.sessionStatus}`,
    ...(input.workflow !== undefined ? [`    workflow       : ${formatWorkflowCockpitSummary(input.workflow)}`] : []),
    `    route commands : ${routeCommandPolicy.literal} literal · ${routeCommandPolicy.parameterized} parameterized · not executed`,
    `    onboarding     : setup ${input.setupConfigured ? "configured" : "not configured"} · /setup · /setup progress --json${setupPolicyLine}`,
    `    safety         : sandbox+approval on · preaction-deny ${input.preactionDeny ? "on" : "off"}`,
    ""
  ].join("\n");
}

function summarizeFrameworkRouteCommandPolicies(
  groups: readonly ChatFrameworkSurfaceAuditGroup[]
): { readonly literal: number; readonly parameterized: number } {
  return groups.reduce(
    (summary, group) => ({
      literal: summary.literal + group.workflowCommandPolicy.literalCommands.length,
      parameterized: summary.parameterized + group.workflowCommandPolicy.parameterizedCommands.length
    }),
    { literal: 0, parameterized: 0 }
  );
}

function buildFrameworkSurfaceAudit(input: ChatFrameworkStatusInput): ChatFrameworkSurfaceAudit {
  const setupDryRunCommand = CHAT_SETUP_ANSWER_FILE_DRY_RUN_COMMAND;
  const groupDefinitions: readonly Omit<ChatFrameworkSurfaceAuditGroup, "workflowCommandPolicy">[] = [
    {
      id: "setup-onboarding",
      label: "Setup and onboarding",
      status: input.setupConfigured ? "ready" : "needs-setup",
      wired: true,
      inspectionCommands: [...CHAT_SETUP_COMMAND_REFERENCE.routeInspectionCommands, "/models --json", "/progress --json", "/blockers --json"],
      workflowCommands: [CHAT_SETUP_BOOTSTRAP_WRITE_COMMAND, setupDryRunCommand, "/setup wizard"],
      setupCommandReference: CHAT_SETUP_COMMAND_REFERENCE,
      evidence: [
        input.setupConfigured ? "project setup config present" : "project setup config missing",
        `setupProof=${CHAT_SETUP_COMMAND_REFERENCE.proofCommands.length}`,
        `verification=${input.setupPolicy?.verification?.length ?? 0}`,
        `sandboxRoots=${input.setupPolicy?.sandboxRoots?.length ?? 0}`
      ]
    },
    {
      id: "command-orientation",
      label: "Command orientation",
      status: "ready",
      wired: true,
      inspectionCommands: ["/help --cheatsheet", "/commands --json", "/commands --quickstart --json"],
      workflowCommands: ["/help /command", "/commands --effect command-only --json"],
      evidence: ["palette=registered", "aliases=visible", "turnEffects=typed"]
    },
    {
      id: "context-workflow",
      label: "Context and coding workflow",
      status: "ready",
      wired: true,
      inspectionCommands: ["/context --json", "/context next --json", "/map --json", "/workflow context-diff --json", "/diff --json", "/copy-context --json", "/handoff --json", "/pr-comments --json"],
      workflowCommands: ["/add <path>", "/read-only <path>", "/code <task>", "/run <command>", "/test [command]", "/undo --json", "/redo --json"],
      evidence: [`workspace=${input.workspaceRoot}`]
    },
    {
      id: "tools-mcp-apps",
      label: "Tools, MCP, apps, plugins, skills, hooks, and IDE",
      status: input.toolCount > 0 ? "ready" : "available",
      wired: true,
      inspectionCommands: ["/capabilities --json", "/tools --json", ...CHAT_M1_TOOL_MCP_COMMAND_ONLY_INSPECTION_COMMANDS, "/autonomy --json"],
      workflowCommands: ["/resources read <uri> --live|--probe --json", "/prompts get <name> --live|--probe --json"],
      evidence: [
        `tools=${input.toolCount}`,
        `mcpTools=${input.mcpToolCount}`,
        `mcpConfigured=${input.mcpConfigured}`,
        `defaultInspection=${CHAT_M1_TOOL_MCP_COMMAND_ONLY_INSPECTION_COMMANDS.join("|")}`,
        "liveProbe=explicit-only"
      ]
    },
    {
      id: "memory-learning",
      label: "Memory and learning",
      status: input.learningEnabled ? "ready" : "available",
      wired: true,
      inspectionCommands: ["/memory --json", "/memory search chat --json", "/memory conflicts --json", "/memory conflict policy --json", "/learned --json", "/audit <id> --json", "/why --json"],
      workflowCommands: ["/correct <convention>", "/rollback <id> --json"],
      evidence: [`memoryStore=${input.memoryStore}`, `learning=${input.learningEnabled ? "on" : "off"}`, "conflictReview=command-only"]
    },
    {
      id: "realtime-notifications",
      label: "Realtime and notifications",
      status: input.realtime?.attachedSessionId !== undefined
        ? "ready"
        : input.realtime?.serverUrl !== undefined
          ? "available"
          : "discoverable",
      wired: true,
      inspectionCommands: ["/realtime --json", "/realtime list --json", "/framework --json"],
      workflowCommands: ["/realtime --live", "/realtime attach <sessionId> --server <url>", "/realtime notifications --once --json"],
      evidence: [
        `serverSource=${input.realtime?.serverSource ?? "none"}`,
        `attached=${input.realtime?.attachedSessionId ?? "none"}`,
        `notification=${input.realtime?.notificationReceiptStatus ?? "unknown"}`
      ]
    },
    {
      id: "society-team",
      label: "Society and team lanes",
      status: "ready",
      wired: true,
      inspectionCommands: ["/agents --json", "/society --json", ...CHAT_M1_TEAM_SOCIETY_COMMAND_ONLY_INSPECTION_COMMANDS, "/tasks --json", "/task <id> --json"],
      workflowCommands: ["/background researcher <task>", "/background coder <task>", "/delegate researcher <task>", "/cancel-task <id>", "/merge-task <id>"],
      evidence: ["delegateTool=true", "manualLanes=researcher,coder"]
    },
    {
      id: "safety-health",
      label: "Safety, permissions, and health",
      status: input.preactionDeny ? "tightened" : "ready",
      wired: true,
      inspectionCommands: ["/sandbox --json", "/permissions --json", "/permissions queue --json", "/permissions grants --json", "/setup check --json", "/setup verify --json", "/health --json", "/doctor --json", "/debug --json", "/usage --json", "/why --json"],
      workflowCommands: ["/approve <prefix>", "/approve revoke <prefix>", "/sandbox-add-read-dir <path>"],
      evidence: [
        "sandbox=true",
        "approvalGate=true",
        `preactionDeny=${input.preactionDeny ? "on" : "off"}`,
        `sentinel=${input.sentinel.level}`,
        `traceEvents=${input.lastTraceEvents}`,
        `health=${input.health?.status ?? "not-built"}`
      ]
    },
    {
      id: "session-handoff",
      label: "Sessions and handoff",
      status: "ready",
      wired: true,
      inspectionCommands: ["/status --json", "/sessions --json", "/handoff next --json", "/release package --json", "/release package-proof --json", "/release package-evidence --json", "/copy-context --json", "/handoff --json"],
      workflowCommands: ["/resume <session-id>", "/fork --json", "/archive --json", "/delete confirm --json"],
      evidence: [`sessionStore=${input.sessionStore}`, `session=${input.sessionId}`]
    }
  ];
  const groups: readonly ChatFrameworkSurfaceAuditGroup[] = groupDefinitions.map((group) => ({
    ...group,
    workflowCommandPolicy: buildChatRouteCommandPolicy(group.workflowCommands)
  }));
  const ready = groups.filter((group) => group.status === "ready" || group.status === "tightened").length;
  const available = groups.filter((group) => group.status === "available" || group.status === "discoverable").length;
  const needsAction = groups.filter((group) => group.status.startsWith("needs-")).length;
  const wired = groups.filter((group) => group.wired).length;
  const missing = groups.length - wired;
  const wiringStatus: ChatFrameworkSurfaceAuditWiringStatus = wired === groups.length
    ? "wired"
    : wired === 0
      ? "missing"
      : "partial";
  const sessionStatus: ChatFrameworkSurfaceAuditSessionStatus = needsAction > 0 ? "needs-action" : "ready";
  const sessionBlockers = groups
    .filter((group) => group.status.startsWith("needs-"))
    .map((group) => group.id);
  return {
    protocol: "omega-chat-framework-surface-audit/v0",
    status: needsAction > 0 ? "needs-action" : "wired",
    wiringStatus,
    sessionStatus,
    coverage: {
      wired,
      total: groups.length,
      ready,
      available,
      needsAction
    },
    wiring: {
      wired,
      missing,
      total: groups.length,
      allWired: missing === 0
    },
    sessionReadiness: {
      ready,
      available,
      needsAction,
      blockers: sessionBlockers
    },
    bridgeCoverage: buildChatM1RouteBridgeCoverage(groups),
    groups,
    safety: {
      auditOnly: true,
      runsCommands: false,
      writes: false,
      startsServer: false,
      readsSecrets: false,
      liveNetwork: false,
      modelTurn: false
    },
    next: ["/commands --json", "/readiness --json", "/capabilities --json", "/health --json"],
    summary: `${wired}/${groups.length} framework component surfaces are reachable from chat commands.`
  };
}

function buildFrameworkReleaseManifest(surfaceAudit: ChatFrameworkSurfaceAudit): ChatFrameworkReleaseManifest {
  const surfaceStatuses = new Map(surfaceAudit.groups.map((group) => [group.id, group.status]));
  const release = buildChatM1ComponentReleaseManifest(
    surfaceAudit.groups.map((group) => ({
      id: group.id,
      label: group.label,
      status: frameworkReleaseComponentStatus(group.status),
      wired: group.wired,
      inspectionCommands: group.inspectionCommands,
      workflowCommands: group.workflowCommands
    })),
    { sourceCommand: "/framework --json" }
  );
  const components = release.components.map((component): ChatFrameworkReleaseComponent => ({
    ...component,
    surfaceStatus: surfaceStatuses.get(component.id) ?? "needs-setup"
  }));
  return {
    ...release,
    sourceCommand: "/framework --json",
    surfaceAuditProtocol: surfaceAudit.protocol,
    components,
    summary: `${release.coverage.versioned}/${release.coverage.total} framework surfaces carry ${release.phase} v${release.version} metadata.`
  };
}

function frameworkReleaseComponentStatus(
  status: ChatFrameworkSurfaceAuditGroupStatus
): ChatM1ComponentReleaseStatus {
  if (status === "needs-setup") {
    return "needs-action";
  }
  if (status === "available" || status === "discoverable") {
    return "available";
  }
  return "ready";
}

export interface ChatSocietyStatusInput {
  readonly json: boolean;
  readonly model: string;
  readonly delegateToolEnabled: boolean;
  readonly manualSubagents: readonly ChatSubAgentStatusDescriptor[];
  readonly mcpToolCount: number;
  readonly commandReference?: ChatTeamCommandReference;
  readonly workflow?: ChatWorkflowCockpitSummary;
}

export function formatSocietyStatus(input: ChatSocietyStatusInput): string {
  const manual = input.manualSubagents.map((agent) => ({
    id: agent.id,
    name: agent.name,
    scope: agent.scope
  }));
  if (input.json) {
    return `${JSON.stringify({
      society: {
        model: input.model,
        autonomousTool: input.delegateToolEnabled ? "delegate_to_society" : undefined,
        manualSubagents: manual,
        mcpToolCount: input.mcpToolCount,
        ...(input.workflow !== undefined ? { workflow: input.workflow } : {}),
        ...(input.commandReference !== undefined ? { commandReference: input.commandReference } : {})
      }
    })}\n`;
  }
  const roster = manual.map((agent) => `    ${agent.id.padEnd(10)} ${agent.scope.padEnd(9)} ${agent.name}`).join("\n");
  return [
    "",
    "  society:",
    // The #1 question after `/society` is "now what?" — name the actual lever up front. `/society` is a STATUS
    // surface; `/society-mode` is what routes a turn through the multi-agent tree.
    "    ▸ run multi-agent: /society-mode elastic - recommended adaptive team; then type your task",
    "    compatibility : /society-mode auto (gate decides direct/fixed/elastic per turn)",
    `    autonomous tool : ${input.delegateToolEnabled ? "delegate_to_society (recursive society tree)" : "disabled"}`,
    `    model           : ${input.model}`,
    ...(input.workflow !== undefined ? [`    workflow        : ${formatWorkflowCockpitSummary(input.workflow)}`] : []),
    "    manual routes   : /delegate <agent> <task>",
    roster,
    ...(input.commandReference !== undefined ? [`    safe next       : ${input.commandReference.safeNextCommands.join(" | ")}`] : []),
    `    external tools  : ${input.mcpToolCount} MCP tool${input.mcpToolCount === 1 ? "" : "s"} available to the main agent`,
    ""
  ].join("\n");
}

export interface ChatSessionStatus {
  readonly sessionId: string;
  readonly agentId: string;
  /** The id the session runs (`claude-fable-5-1`). */
  readonly model: string;
  /** The name typed for the session's model and the id it named; shown beside {@link model} while that id is current. */
  readonly requestedModel?: ChatRequestedModel | undefined;
  readonly provider: string;
  readonly projectId: string;
  readonly workspaceRoot: string;
  readonly turns: number;
  readonly cost: { readonly outcomes?: TurnOutcomes; readonly inputTokens: number; readonly outputTokens: number; readonly usd: number; readonly priced: boolean; readonly unpricedReasons?: readonly string[] };
  readonly operator: ChatOperatorSnapshot;
  readonly mcpSmartRouting?: McpSmartRoutingPlan;
  readonly verifyTree?: { readonly mode: VerifyTreeMode; readonly lastVerdict?: string; readonly totalRuns?: number; readonly totalRollbacks?: number };
  readonly trajectDb?: Pick<TrajectDbBridgeStatus, "mode" | "connected" | "url" | "recallEnabled" | "totalTrajectories">;
  readonly livingMemory?: LivingMemoryTelemetry;
}

export interface ChatStatusOperatorLoop {
  readonly protocol: "omega-chat-status-operator-loop/v0";
  readonly nowCommand: "/now --json";
  readonly activityCommand: "/activity --json";
  readonly activityAliases: typeof ACTIVITY_ALIASES;
  readonly terminalSetupCommand: "/terminal-setup --json";
  readonly homeCommand: "/home";
  readonly interruptCommands: typeof ACTIVITY_STOP_COMMANDS;
  readonly queuePolicy: {
    readonly summary: string;
    readonly commandOnlySlashDrainsAfterTurn: true;
    readonly promptTextQueuesAfterTurn: true;
    readonly modelTurnSlashQueuesAfterTurn: true;
    readonly unknownSlashQueuesAfterTurn: true;
  };
  readonly stopCancel: {
    readonly summary: string;
    readonly commands: typeof ACTIVITY_STOP_COMMANDS;
    readonly queuesCommand: false;
  };
  readonly recovery: {
    readonly afterFailure: string;
    readonly afterInterrupt: string;
    readonly commands: typeof CHAT_FAILURE_RECOVERY_COMMANDS;
  };
  readonly stateGuide: typeof CHAT_ACTIVITY_STATE_GUIDE;
  readonly next: readonly string[];
  readonly safety: {
    readonly receiptOnly: true;
    readonly commandOnly: true;
    readonly runsCommands: false;
    readonly runsShell: false;
    readonly writes: false;
    readonly liveNetwork: false;
    readonly readsSecrets: false;
    readonly modelTurn: false;
  };
}

export function buildStatusOperatorLoop(): ChatStatusOperatorLoop {
  return {
    protocol: "omega-chat-status-operator-loop/v0",
    nowCommand: "/now --json",
    activityCommand: "/activity --json",
    activityAliases: ACTIVITY_ALIASES,
    terminalSetupCommand: "/terminal-setup --json",
    homeCommand: "/home",
    interruptCommands: ACTIVITY_STOP_COMMANDS,
    queuePolicy: {
      summary: "during an active turn, command-only slash input drains after the turn; text/model slash/unknown slash input queues as the next turn",
      commandOnlySlashDrainsAfterTurn: true,
      promptTextQueuesAfterTurn: true,
      modelTurnSlashQueuesAfterTurn: true,
      unknownSlashQueuesAfterTurn: true
    },
    stopCancel: {
      summary: "/stop and /cancel abort the active turn and are not queued",
      commands: ACTIVITY_STOP_COMMANDS,
      queuesCommand: false
    },
    recovery: {
      afterFailure: "use /retry to queue the latest request again, or /retry --json to preview before retrying",
      afterInterrupt: "after Ctrl-C, /stop, or /cancel, revise the next prompt or inspect history; no stopped command is replayed",
      commands: CHAT_FAILURE_RECOVERY_COMMANDS
    },
    stateGuide: CHAT_ACTIVITY_STATE_GUIDE,
    next: [
      "/now --json",
      "/activity --json",
      "/terminal-setup --json",
      "/home",
      ...CHAT_FAILURE_RECOVERY_COMMANDS,
      "/stop",
      "/cancel"
    ],
    safety: {
      receiptOnly: true,
      commandOnly: true,
      runsCommands: false,
      runsShell: false,
      writes: false,
      liveNetwork: false,
      readsSecrets: false,
      modelTurn: false
    }
  };
}

export function formatSessionStatus(
  status: ChatSessionStatus,
  json: boolean,
  options?: { readonly compact?: boolean }
): string {
  const operatorLoop = buildStatusOperatorLoop();
  const liveTerminalUx = buildChatLiveTerminalUxReceipt("/status --json");
  const requestedModel = requestedModelName(status.model, status.requestedModel);
  if (json) {
    return `${JSON.stringify({
      status: {
        protocol: "omega-chat-status/v0",
        generatedAt: new Date().toISOString(),
        sessionId: status.sessionId,
        agent: status.agentId,
        model: status.model,
        ...(requestedModel !== undefined ? { requestedModel } : {}),
        provider: status.provider,
        project: status.projectId,
        workspace: status.workspaceRoot,
        turns: status.cost.outcomes?.submitted ?? status.turns,
        ...(status.cost.outcomes ? { outcomes: status.cost.outcomes } : {}),
        cost: {
          inputTokens: status.cost.inputTokens,
          outputTokens: status.cost.outputTokens,
          ...(status.cost.priced ? { usd: Number(status.cost.usd.toFixed(4)) } : {})
        },
        operator: status.operator,
        ...(status.verifyTree !== undefined ? { verifyTree: status.verifyTree } : {}),
        ...(status.trajectDb !== undefined ? { trajectDb: status.trajectDb } : {}),
        ...(status.livingMemory !== undefined ? { livingMemory: status.livingMemory } : {}),
        ...(status.mcpSmartRouting?.active === true ? { mcpSmartRouting: status.mcpSmartRouting } : {}),
        operatorLoop,
        liveTerminalUx
      }
    })}\n`;
  }
  const costLine = `${status.cost.inputTokens} tok in · ${status.cost.outputTokens} out` +
    (status.cost.priced ? ` · ~$${status.cost.usd.toFixed(2)}` : ` · (${unpricedCostReason(status.cost) ?? "price unknown"})`);
  const summaryLines = [
    "",
    `  session: ${status.sessionId}   (resume later with --session ${status.sessionId})`,
    `  agent: ${status.agentId} · model: ${formatChatModelLabel(status.model, requestedModel)} · provider: ${status.provider}`,
    `  project: ${status.projectId} · sandbox: ${status.workspaceRoot}`,
    status.cost.outcomes ? `  ${outcomeLine(status.cost.outcomes)}\n  ${costLine}` : `  turns this session: ${status.turns} · ${costLine}`,
    `  operator: ${formatOperatorOneLine(status.operator)}`,
    ...(status.verifyTree !== undefined
      ? [`  verify-tree: ${status.verifyTree.mode}${status.verifyTree.lastVerdict !== undefined ? ` (last: ${status.verifyTree.lastVerdict})` : ""}`]
      : []),
    ...(status.trajectDb !== undefined
      ? (() => {
          const tdbUrl = ownField(status.trajectDb, "url");
          return [`  trajectdb: ${status.trajectDb.mode}${status.trajectDb.connected && tdbUrl !== undefined ? ` (${tdbUrl})` : ""} · ${status.trajectDb.totalTrajectories} trace(s) · recall=${status.trajectDb.recallEnabled ? "on" : "off"}`];
        })()
      : []),
    ...(status.livingMemory !== undefined
      ? [`  ${formatLivingMemoryStatusLine(status.livingMemory)}`]
      : []),
    ...(status.mcpSmartRouting?.active === true
      ? [`  mcp routing: ${status.mcpSmartRouting.receipt}`]
      : [])
  ];
  if (options?.compact === true) {
    return [
      ...summaryLines,
      "  tips: /status --json (full telemetry) · /overview · /doctor · /model",
      ""
    ].join("\n");
  }
  return [
    ...summaryLines,
    `  operator loop: ${operatorLoop.nowCommand} · ${operatorLoop.activityCommand} (${operatorLoop.activityAliases.join(", ")}) · ${operatorLoop.terminalSetupCommand} · ${operatorLoop.homeCommand} · stop ${operatorLoop.interruptCommands.join(" | ")} · queues command-only slash after turn`,
    `  live ux: ${formatLiveTerminalUxOneLine(liveTerminalUx)}`,
    `  states: ${formatOperatorStateGuide(operatorLoop.stateGuide)}`,
    `  recovery: ${operatorLoop.recovery.commands.join(" | ")}`,
    ""
  ].join("\n");
}

function formatOperatorStateGuide(stateGuide: typeof CHAT_ACTIVITY_STATE_GUIDE): string {
  return stateGuide
    .map((state) => `${state.state}=${state.lifecycle === "active" ? state.indicatorState : "settled"}`)
    .join(" | ");
}

export interface ChatConfigStatusInput {
  readonly json: boolean;
  readonly model: string;
  readonly providerId: string;
  readonly backend: string;
  readonly workspaceRoot: string;
  readonly projectId: string;
  readonly rich: boolean;
  readonly maxRetries: number;
  readonly learningEnabled: boolean;
  readonly preactionDeny: boolean;
  readonly operator: ChatOperatorSnapshot;
  readonly config: ChatConfig;
  readonly mcpServerCount: number;
  readonly mcpToolCount: number;
  readonly sentinelTokenBudget?: number;
  readonly sentinelCostBudgetUsd?: number;
  readonly workflow?: ChatWorkflowCockpitSummary;
  /** The model registry overlay's view for the active model (context window, compaction, files). */
  readonly modelRegistry?: ChatModelRegistryConfigView;
  /** Per-key provenance rendered as a source badge in human config output and exposed in JSON. */
  readonly provenance?: readonly ConfigKeyProvenance[];
}

function configSourceBadge(input: ChatConfigStatusInput, key: string): string {
  const entry = input.provenance?.find((candidate) => candidate.key === key);
  return entry === undefined ? "" : ` [source: ${entry.winner}]`;
}

export function formatConfigStatus(input: ChatConfigStatusInput): string {
  const configured = {
    model: input.config.model,
    backend: input.config.backend,
    maxRetries: input.config.maxRetries,
    plain: input.config.plain,
    learning: input.config.learning,
    preactionDeny: input.config.preactionDeny,
    tokenBudget: input.config.tokenBudget,
    costBudgetUsd: input.config.costBudgetUsd,
    terminalPreferences: input.config.terminalPreferences,
    setupCompletedAt: input.config.setup?.completedAt,
    mcpServers: (input.config.mcpServers ?? []).map((server) => ({
      name: server.name,
      transport: server.url !== undefined ? (server.transport === "sse" || server.transport === "auto" ? server.transport : "http") : "stdio",
      trusted: server.trusted === true
    }))
  };
  const effective = {
    model: input.model,
    provider: input.providerId,
    backend: input.backend,
    project: input.projectId,
    workspace: input.workspaceRoot,
    richRendering: input.rich,
    maxRetries: input.maxRetries,
    learning: input.learningEnabled,
    preactionDeny: input.preactionDeny,
    operator: input.operator,
    mcp: { servers: input.mcpServerCount, bridgedTools: input.mcpToolCount },
    budgets: {
      ...(input.sentinelTokenBudget !== undefined ? { token: input.sentinelTokenBudget } : {}),
      ...(input.sentinelCostBudgetUsd !== undefined ? { usd: input.sentinelCostBudgetUsd } : {})
    },
    ...(input.modelRegistry !== undefined ? { modelRegistry: input.modelRegistry } : {})
  };
  if (input.json) {
    return `${JSON.stringify({
      config: {
        effective,
        configured,
        ...(input.provenance !== undefined ? { provenance: input.provenance } : {}),
        ...(input.workflow !== undefined ? { workflow: input.workflow } : {})
      }
    })}\n`;
  }
  const configuredLines = [
    input.config.backend !== undefined ? `    config backend     : ${input.config.backend}${configSourceBadge(input, "backend")}` : undefined,
    input.config.model !== undefined ? `    config model       : ${input.config.model}${configSourceBadge(input, "model")}` : undefined,
    input.config.maxRetries !== undefined ? `    config retries     : ${input.config.maxRetries}${configSourceBadge(input, "maxRetries")}` : undefined,
    input.config.plain !== undefined ? `    config plain       : ${input.config.plain ? "on" : "off"}${configSourceBadge(input, "plain")}` : undefined,
    input.config.learning !== undefined ? `    config learning    : ${input.config.learning ? "on" : "off"}${configSourceBadge(input, "learning")}` : undefined,
    input.config.preactionDeny !== undefined ? `    config safety      : preaction-deny=${input.config.preactionDeny ? "on" : "off"}${configSourceBadge(input, "preactionDeny")}` : undefined,
    input.config.tokenBudget !== undefined ? `    config token budget: ${input.config.tokenBudget}${configSourceBadge(input, "tokenBudget")}` : undefined,
    input.config.costBudgetUsd !== undefined ? `    config USD budget  : ${input.config.costBudgetUsd}${configSourceBadge(input, "costBudgetUsd")}` : undefined,
    input.config.terminalPreferences !== undefined ? `    config terminal    : ${formatTerminalPreferencesOneLine(input.config.terminalPreferences)}${configSourceBadge(input, "theme")}` : undefined,
    input.config.setup?.completedAt !== undefined ? `    config setup       : completed ${input.config.setup.completedAt}` : undefined,
    input.mcpServerCount > 0 ? `    config MCP servers : ${input.mcpServerCount}` : undefined
  ].filter((line): line is string => line !== undefined);
  return [
    "",
    "  config:",
    `    model/provider     : ${input.model} / ${input.providerId}${configSourceBadge(input, "model")}`,
    `    backend            : ${input.backend}${configSourceBadge(input, "backend")}`,
    `    project/workspace  : ${input.projectId} / ${input.workspaceRoot}`,
    `    render/retry       : ${input.rich ? "rich" : "plain"} / maxRetries=${input.maxRetries}${configSourceBadge(input, "maxRetries")}`,
    `    memory/learning    : project memory on / learning=${input.learningEnabled ? "on" : "off"}${configSourceBadge(input, "learning")}`,
    `    operator           : ${formatOperatorOneLine(input.operator)}${configSourceBadge(input, "permissionMode")}`,
    `    MCP                : ${input.mcpServerCount} server(s), ${input.mcpToolCount} bridged tool(s)`,
    ...(input.workflow !== undefined ? [`    workflow           : ${formatWorkflowCockpitSummary(input.workflow)}`] : []),
    `    safety             : preaction-deny=${input.preactionDeny ? "on" : "off"}${configSourceBadge(input, "preactionDeny")} · secrets never read from config`,
    input.sentinelTokenBudget !== undefined || input.sentinelCostBudgetUsd !== undefined
      ? `    budgets            : ${input.sentinelTokenBudget !== undefined ? `${input.sentinelTokenBudget} tokens` : "no token budget"} · ${input.sentinelCostBudgetUsd !== undefined ? `$${input.sentinelCostBudgetUsd}` : "no USD budget"}`
      : "    budgets            : none configured",
    ...(input.modelRegistry !== undefined ? formatModelRegistryConfigLines(input.modelRegistry) : []),
    ...(configuredLines.length > 0 ? ["    configured defaults:", ...configuredLines] : ["    configured defaults: none"]),
    ""
  ].join("\n");
}

function formatTerminalPreferencesOneLine(preferences: NonNullable<ChatConfig["terminalPreferences"]>): string {
  const parts: string[] = [];
  if (preferences.title !== undefined) {
    parts.push(`title=${preferences.title}`);
  }
  if (preferences.theme !== undefined) {
    parts.push(`theme=${preferences.theme}`);
  }
  if (preferences.statusline !== undefined) {
    parts.push(`statusline=${preferences.statusline ? "on" : "off"}`);
  }
  if (preferences.keymap !== undefined) {
    parts.push(`keymap=${preferences.keymap}`);
  }
  if (preferences.vimMode !== undefined) {
    parts.push(`vim=${preferences.vimMode ? "on" : "off"}`);
  }
  return parts.length > 0 ? parts.join(" · ") : "none";
}

export type EgressHostSource = "contacted" | "session_grant" | "one_time_grant" | "env_allowlist";

export interface EgressHostEntry {
  readonly host: string;
  readonly sources: readonly EgressHostSource[];
}

export interface EgressHostStatusRecord {
  readonly host: string;
  readonly sources: readonly EgressHostSource[];
  readonly labels: readonly string[];
}

const EGRESS_SOURCE_ORDER: readonly EgressHostSource[] = ["session_grant", "one_time_grant", "env_allowlist", "contacted"];
const EGRESS_SOURCE_LABELS: Readonly<Record<EgressHostSource, string>> = {
  session_grant: "session grant",
  one_time_grant: "one-time grant",
  env_allowlist: "env allowlist",
  contacted: "used"
};

export function recordEgressHostSource(
  store: Map<string, Set<EgressHostSource>>,
  host: string,
  kind: "session_grant" | "one_time_grant" | "contacted" | "granted"
): void {
  const normalized = host.trim().toLowerCase();
  if (!normalized) return;
  const source: EgressHostSource = kind === "granted" ? "session_grant" : kind;
  let set = store.get(normalized);
  if (set === undefined) {
    set = new Set<EgressHostSource>();
    store.set(normalized, set);
  }
  set.add(source);
}

export function snapshotEgressHostEntries(store: ReadonlyMap<string, ReadonlySet<EgressHostSource>>): EgressHostEntry[] {
  return [...store.entries()]
    .map(([host, sources]) => ({
      host,
      sources: EGRESS_SOURCE_ORDER.filter((source) => sources.has(source))
    }))
    .sort((a, b) => a.host.localeCompare(b.host));
}

export interface ChatPermissionsStatusInput {
  readonly json: boolean;
  readonly workspaceRoot: string;
  readonly preactionDeny: boolean;
  readonly deniedCommands: readonly string[];
  readonly forbiddenPaths: readonly string[];
  readonly tools: readonly ToolDefinition[];
  readonly mcpToolNames: ReadonlySet<string>;
  readonly operator: ChatOperatorSnapshot;
  readonly workflow?: ChatWorkflowCockpitSummary;
  /** Test seam: the network-"none" host probes behind the receipt's `networkNone`. Unset, this host is asked. */
  readonly networkHost?: SandboxNetworkNoneHostInput;
  /** Session-granted or contacted `web_fetch` / `web_fetch_many` egress hosts (AC3). */
  readonly egressHosts?: readonly string[];
  /** Source-tagged egress hosts (`session_grant`, `one_time_grant`, `env_allowlist`, `contacted`). */
  readonly egressHostEntries?: readonly EgressHostEntry[];
  /** Environment used to resolve `OMEGA_WEB_FETCH_ALLOWED_DOMAINS` for `/permissions`. */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/** The one plain sentence /permissions leads with — derived from the LIVE operator mode, never hardcoded. */
export function permissionModeHeadline(mode: ChatPermissionMode): string {
  switch (mode) {
    case "default":
      return "Mode: default — Omega asks before editing files or running risky shell commands.";
    case "auto-edit":
      return "Mode: auto-edit — file edits run without asking; shell commands and deletes still ask.";
    case "plan":
      return "Mode: plan — read-only; Omega proposes changes but runs nothing.";
    case "full-access":
      return "Mode: full-access — Omega runs commands and edits files WITHOUT asking. Type /mode default to turn prompts back on.";
  }
}

/** the shell gate where this host gives chat's shell no Linux mount namespace (default and auto-edit modes). */
export const UNCONFINED_SHELL_GATE = "every command asks: this host gives the shell no filesystem isolation (omega doctor sandbox)";

function permissionGatesForMode(mode: ChatPermissionMode): {
  readonly shell: string;
  readonly fileEdits: string;
  readonly irreversibleDeletes: string;
} {
  switch (mode) {
    case "default":
      return {
        shell: "only clearly safe (low-risk) commands run on their own; everything else asks",
        fileEdits: "asks before every file edit",
        irreversibleDeletes: "always asks; denied without approval"
      };
    case "auto-edit":
      return {
        shell: "only clearly safe (low-risk) commands run on their own; everything else asks",
        fileEdits: "in-workspace edits run without asking",
        irreversibleDeletes: "always asks; denied without approval"
      };
    case "plan":
      return {
        shell: "blocked (read-only mode)",
        fileEdits: "blocked (read-only mode)",
        irreversibleDeletes: "blocked (read-only mode)"
      };
    case "full-access":
      return {
        shell: "runs without asking",
        fileEdits: "run without asking",
        irreversibleDeletes: "run without asking"
      };
  }
}

export function formatPermissionsStatus(input: ChatPermissionsStatusInput): string {
  const readOnlyTools = input.tools
    .filter((tool) => tool.annotations?.readOnly === true)
    .map((tool) => tool.name)
    .sort();
  const mutatingTools = input.tools
    .filter((tool) => tool.annotations?.readOnly !== true)
    .map((tool) => tool.name)
    .sort();
  const mcpTools = [...input.mcpToolNames].sort();
  const mode: ChatPermissionMode = input.operator.permissionMode ?? "default";
  const gates = permissionGatesForMode(mode);
  // `writableRoot` is the FILE-TOOL claim. A spawned shell honours a different, weaker boundary, so
  // the enforcement report ships alongside it rather than letting one root imply both.
  const { enforcement: confinement, tempDirectory, networkNone } = chatSandboxReceipt(
    input.workspaceRoot,
    input.operator.extraReadDirs,
    input.networkHost !== undefined ? { networkHost: input.networkHost } : {}
  );
  // without the mount namespace the approval gate holds back even a low-risk command, so say so.
  const shellGate = (mode === "default" || mode === "auto-edit") && confinementReportUnconfined(confinement) ? UNCONFINED_SHELL_GATE : gates.shell;
  const envAllowlistedEgress = parseWebFetchAllowedDomains(input.env ?? process.env);
  const mergedEgress = new Map<string, Set<EgressHostSource>>();
  const addEgressSource = (host: string, source: EgressHostSource): void => {
    const normalized = host.trim().toLowerCase();
    if (!normalized) return;
    let set = mergedEgress.get(normalized);
    if (set === undefined) {
      set = new Set<EgressHostSource>();
      mergedEgress.set(normalized, set);
    }
    set.add(source);
  };
  for (const host of envAllowlistedEgress) addEgressSource(host, "env_allowlist");
  for (const entry of input.egressHostEntries ?? []) {
    for (const source of entry.sources) addEgressSource(entry.host, source);
  }
  for (const host of input.egressHosts ?? []) {
    const normalized = host.trim().toLowerCase();
    if (!normalized) continue;
    if (!mergedEgress.has(normalized) || (mergedEgress.get(normalized)!.size === 1 && mergedEgress.get(normalized)!.has("env_allowlist"))) {
      addEgressSource(normalized, "contacted");
    }
  }
  const egressHostDetails: EgressHostStatusRecord[] = [...mergedEgress.entries()]
    .map(([host, set]) => {
      const sources = EGRESS_SOURCE_ORDER.filter((source) => set.has(source));
      return {
        host,
        sources,
        labels: sources.map((source) => EGRESS_SOURCE_LABELS[source])
      };
    })
    .sort((a, b) => a.host.localeCompare(b.host));
  const egressHosts = egressHostDetails.map((entry) => entry.host);
  const sessionEgressGrants = egressHostDetails
    .filter((entry) => entry.sources.includes("session_grant"))
    .map((entry) => entry.host);
  const status = {
    workspace: input.workspaceRoot,
    sandbox: {
      enabled: true,
      writableRoot: input.workspaceRoot,
      claimScope: "file-tools",
      enforcement: confinement,
      tempDirectory,
      networkNone,
      deniedCommands: [...input.deniedCommands],
      forbiddenPaths: [...input.forbiddenPaths]
    },
    approval: {
      mode,
      modeSummary: describePermissionMode(mode),
      shell: shellGate,
      fileEdits: gates.fileEdits,
      irreversibleDeletes: gates.irreversibleDeletes,
      preactionDeny: input.preactionDeny,
      sessionApprovals: input.operator.approvedCommands,
      sessionEgressGrants,
      egressHosts,
      egressHostDetails
    },
    egressHosts,
    egressHostDetails,
    extraReadDirs: input.operator.extraReadDirs,
    tools: {
      readOnly: readOnlyTools,
      writesOrActs: mutatingTools,
      mcp: mcpTools
    },
    ...(input.workflow !== undefined ? { workflow: input.workflow } : {})
  };
  if (input.json) {
    return `${JSON.stringify({ permissions: status })}\n`;
  }
  const sessionAllowParts: string[] = [];
  if (input.operator.approvedCommands.length > 0) {
    sessionAllowParts.push(`${input.operator.approvedCommands.length} command prefix(es): ${input.operator.approvedCommands.join(", ")}`);
  }
  if (sessionEgressGrants.length > 0) {
    sessionAllowParts.push(`session host grant(s): ${sessionEgressGrants.join(", ")}`);
  }
  const sessionAllows = sessionAllowParts.length > 0 ? sessionAllowParts.join(" · ") : "none";
  const egressLine = egressHostDetails.length > 0
    ? [`    Egress hosts: ${egressHostDetails.map((entry) => `${entry.host} (${entry.labels.join(", ")})`).join(", ")}`]
    : [];
  return [
    "",
    "  permissions:",
    `    ${permissionModeHeadline(mode)}`,
    ...(shellGate === UNCONFINED_SHELL_GATE ? [`    Shell commands: ${UNCONFINED_SHELL_GATE}`] : []),
    `    Workspace: ${input.workspaceRoot} — file-tool writes stay inside it (${input.forbiddenPaths.length} protected path(s), ${input.deniedCommands.length} blocked command(s))`,
    `    Shell: ${confinement.shell.writeConfinement === "enforced" && confinement.shell.kernelRules !== undefined
      ? `writes confined by ${confinement.shell.mechanism}; kernel-enforced (${describeKernelRules(confinement.shell.kernelRules, input.workspaceRoot)}); other reads NOT confined`
      : confinement.shell.writeConfinement === "enforced"
        ? `writes confined by ${confinement.shell.mechanism}; other reads NOT confined`
        : "NOT confined — a command can read AND write outside the workspace; protected paths are checked by the text guard only"} · /sandbox for the rules`,
    ...(networkNone.enforceable ? [] : [`    Network "none": ${networkNone.summary.replace(/^network "none": /u, "")}`]),
    `    Allowed without asking this session: ${sessionAllows}`,
    ...egressLine,
    `    Tools: ${readOnlyTools.length} read-only · ${mutatingTools.length} can make changes · ${mcpTools.length} from connected apps`,
    "    Details: /permissions --json · switch modes with /mode or Shift+Tab",
    ""
  ].join("\n");
}

export interface ChatSetupStatusInput {
  readonly json: boolean;
  readonly backend: string;
  readonly model: string;
  readonly workspaceRoot: string;
  readonly projectId: string;
  readonly hasMcpServers: boolean;
  readonly learningEnabled: boolean;
  readonly preactionDeny: boolean;
  readonly config: ChatConfig;
  readonly configPath: string;
}

export interface ChatSetupStatusCheck {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
  readonly next?: string;
}

const CHAT_SETUP_LAUNCHPAD_PROTOCOL = "omega-chat-setup-launchpad/v0";

export interface ChatSetupLaunchpadStep {
  readonly order: number;
  readonly id: string;
  readonly label: string;
  readonly state: string;
  readonly command: string;
  readonly displayCommand: string;
  readonly copyable: boolean;
  readonly boundary: string;
  readonly writes: boolean;
  readonly requiresConfirmation: boolean;
  readonly detail: string;
}

export interface ChatSetupLaunchpad {
  readonly protocol: typeof CHAT_SETUP_LAUNCHPAD_PROTOCOL;
  readonly mode: "first-run-terminal";
  readonly status: ChatSetupNextStatus;
  readonly nextCommand: string;
  readonly displayNextCommand: string;
  readonly copyableNextCommand: string;
  readonly path: readonly string[];
  readonly steps: readonly ChatSetupLaunchpadStep[];
  readonly visibleLocalCommands: readonly string[];
  readonly displayVisibleLocalCommands: readonly string[];
  readonly confirmedWriteCommands: readonly string[];
  readonly displayConfirmedWriteCommands: readonly string[];
  readonly localCheckCommands: readonly string[];
  readonly displayLocalCheckCommands: readonly string[];
  readonly manualHandoffCommand: string;
  readonly displayManualHandoffCommand: string;
  readonly hiddenBackendPolicy: ChatSetupFirstRunSummary["receipt"]["hiddenBackendPolicy"];
  readonly hiddenMessagingPolicy: ChatSetupFirstRunSummary["receipt"]["hiddenMessagingPolicy"];
  readonly releaseAfterSetup: readonly string[];
  readonly safety: {
    readonly receiptOnly: true;
    readonly commandsNotExecuted: true;
    readonly localTerminalOnly: true;
    readonly backendHeavyHiddenByDefault: true;
    readonly writes: false;
    readonly startsServer: false;
    readonly readsSecrets: false;
    readonly liveNetwork: false;
    readonly modelTurn: false;
  };
}

export interface ChatSetupStatusReceipt {
  readonly protocol: "omega-chat-setup-status/v0";
  readonly command: typeof CHAT_SETUP_STATUS_COMMAND;
  readonly ok: boolean;
  readonly status: "ready" | "needs-setup";
  readonly project: string;
  readonly workspace: string;
  readonly configPath: string;
  readonly backend: string;
  readonly model: string;
  readonly checks: readonly ChatSetupStatusCheck[];
  readonly config?: ChatConfig["setup"];
  readonly bridge: ReturnType<typeof buildChatSetupRemediationBridge>;
  readonly firstRunSummary: ChatSetupFirstRunSummary;
  readonly launchpad: ChatSetupLaunchpad;
  readonly safety: {
    readonly writes: false;
    readonly startsServer: false;
    readonly readsSecrets: false;
    readonly liveNetwork: false;
    readonly modelTurn: false;
  };
  readonly commands: {
    readonly next: string;
    readonly progress: string;
    readonly bootstrap: string;
    readonly questions: string;
    readonly plan: string;
    readonly verify: string;
    readonly smoke: string;
    readonly wizard: string;
  };
  readonly next: string;
}

export interface ChatSetupCheckInput extends ChatSetupStatusInput {
  readonly configPath: string;
  readonly commands: {
    readonly build?: string;
    readonly test?: string;
    readonly lint?: string;
  };
}

export interface ChatSetupCheck {
  readonly name: string;
  readonly level: "required" | "recommended";
  readonly ok: boolean;
  readonly detail: string;
  readonly next?: string;
}

export function formatSetupStatus(input: ChatSetupStatusInput): string {
  const providerOk = setupStatusProviderConfigured(input.backend);
  const projectConfigured = input.config.setup?.completedAt !== undefined;
  const setupBridgeStatus: ChatSetupNextStatus = !projectConfigured
    ? "needs-project-config"
    : !providerOk
      ? "needs-provider"
      : "ready-to-verify";
  const receiptNext = okSetupStatusNext(projectConfigured, providerOk);
  const firstRunSummary = buildChatSetupFirstRunSummary({
    status: setupBridgeStatus,
    exactNext: receiptNext
  });
  const launchpad = buildSetupLaunchpad(firstRunSummary);
  const checks: readonly ChatSetupStatusCheck[] = [
    { name: "workspace", ok: true, detail: input.workspaceRoot },
    {
      name: "provider",
      ok: providerOk,
      detail: providerOk ? setupStatusProviderDetail(input.backend, input.model) : "no provider backend selected",
      ...(!providerOk ? { next: "omega setup or /models --json" } : {})
    },
    { name: "memoryLearning", ok: input.learningEnabled, detail: input.learningEnabled ? "on" : "off" },
    { name: "permissions", ok: true, detail: input.preactionDeny ? "preaction-deny on" : "sandbox + approval gate" },
    {
      name: "mcp",
      ok: input.hasMcpServers,
      detail: input.hasMcpServers ? "configured" : "none yet — optional; /mcp add gives Omega extra tools",
      ...(!input.hasMcpServers ? { next: "/mcp add" } : {})
    },
    {
      name: "projectConfig",
      ok: projectConfigured,
      detail: input.config.setup?.completedAt ?? "not run",
      ...(input.config.setup?.completedAt === undefined ? { next: CHAT_SETUP_BOOTSTRAP_WRITE_COMMAND } : {})
    }
  ];
  const ok = projectConfigured && providerOk;
  const receipt: ChatSetupStatusReceipt = {
    protocol: "omega-chat-setup-status/v0",
    command: CHAT_SETUP_STATUS_COMMAND,
    ok,
    status: ok ? "ready" : "needs-setup",
    project: input.projectId,
    workspace: input.workspaceRoot,
    configPath: input.configPath,
    backend: input.backend,
    model: input.model,
    checks,
    ...(input.config.setup !== undefined ? { config: input.config.setup } : {}),
    bridge: buildChatSetupRemediationBridge(CHAT_SETUP_STATUS_COMMAND, setupBridgeStatus),
    firstRunSummary,
    launchpad,
    safety: {
      writes: false,
      startsServer: false,
      readsSecrets: false,
      liveNetwork: false,
      modelTurn: false
    },
    commands: {
      next: CHAT_SETUP_NEXT_COMMAND,
      progress: "/setup progress --json",
      bootstrap: "/setup bootstrap --json",
      questions: "/setup questions --json",
      plan: "/setup plan --json",
      verify: "/setup verify --json",
      smoke: "/setup smoke --json",
      wizard: "/setup wizard"
    },
    next: ok ? "/readiness --json" : receiptNext
  };
  if (input.json) {
    return `${JSON.stringify({ setup: receipt })}\n`;
  }
  const body = checks
    .map((check) => `    ${check.ok ? "✓" : "•"} ${check.name.padEnd(14)} ${check.detail}`)
    .join("\n");
  const budgetLine = input.config.tokenBudget !== undefined || input.config.costBudgetUsd !== undefined
    ? `    budgets       ${input.config.tokenBudget !== undefined ? `${input.config.tokenBudget} tokens` : "no token budget"} · ${input.config.costBudgetUsd !== undefined ? `$${input.config.costBudgetUsd}` : "no USD budget"}`
    : undefined;
  return [
    "",
    "  setup status:",
    `    receipt        ${receipt.protocol}`,
    `    command        ${receipt.command}`,
    `    status         ${receipt.status}`,
    `    bridge         ${receipt.bridge.protocol} · ${receipt.bridge.status} · ${receipt.bridge.commandPlans.length} plans`,
    `    config         ${input.configPath}`,
    `    launchpad      ${receipt.launchpad.protocol} · ${receipt.launchpad.mode}`,
    // OT-FIX-TUI-1-c: once setup is done the receipt points at `/readiness --json`; without OMEGA_MAINTAINER=1 the
    // human card names no maintainer command (copy command, flow and next); --json keeps the receipt's.
    `    copy command   ${displaySetupLaunchpadCommandForHuman(offeredSetupNextCommand(receipt.launchpad.nextCommand))}`,
    `    first-run      ${receipt.launchpad.path.join(" -> ")}`,
    ...formatSetupLaunchpadFlowLine(receipt.launchpad),
    `    verify         ${receipt.launchpad.displayLocalCheckCommands.join(" | ")}`,
    `    handoff        ${receipt.launchpad.displayManualHandoffCommand} (${receipt.firstRunSummary.path.deliveryBoundary.defaultMessagingDelivery}; live delivery hidden)`,
    `    hidden         backend/cloud/live messaging stay hidden until explicit receipt or provider setup`,
    body,
    `    safety        writes=${receipt.safety.writes} secrets=${receipt.safety.readsSecrets} live=${receipt.safety.liveNetwork} model=${receipt.safety.modelTurn}`,
    ...(budgetLine !== undefined ? [budgetLine] : []),
    `    next           ${displaySetupLaunchpadCommandForHuman(offeredSetupNextCommand(receipt.next))}   (or omega setup for credential onboarding)`,
    ""
  ].join("\n");
}

function okSetupStatusNext(projectConfigured: boolean, providerOk: boolean): string {
  if (!projectConfigured) {
    return CHAT_SETUP_BOOTSTRAP_WRITE_COMMAND;
  }
  if (!providerOk) {
    return "omega setup";
  }
  return "/readiness --json";
}

function buildSetupLaunchpad(summary: ChatSetupFirstRunSummary): ChatSetupLaunchpad {
  return {
    protocol: CHAT_SETUP_LAUNCHPAD_PROTOCOL,
    mode: "first-run-terminal",
    status: summary.status,
    nextCommand: summary.exactNext,
    displayNextCommand: displaySetupLaunchpadCommandForHuman(summary.exactNext),
    copyableNextCommand: summary.receipt.copyableNextCommand,
    path: summary.path.phaseOrder,
    steps: summary.receipt.steps.map((step) => ({
      order: step.order,
      id: step.id,
      label: step.label,
      state: step.state,
      command: step.command,
      displayCommand: displaySetupLaunchpadCommandForHuman(step.command),
      copyable: step.copyable,
      boundary: step.boundary,
      writes: step.writes,
      requiresConfirmation: step.requiresConfirmation,
      detail: step.detail
    })),
    visibleLocalCommands: summary.receipt.visibleLocalCommands,
    displayVisibleLocalCommands: summary.receipt.visibleLocalCommands.map(displaySetupLaunchpadCommandForHuman),
    confirmedWriteCommands: summary.receipt.confirmedWriteCommands,
    displayConfirmedWriteCommands: summary.receipt.confirmedWriteCommands.map(displaySetupLaunchpadCommandForHuman),
    localCheckCommands: summary.receipt.localCheckCommands,
    displayLocalCheckCommands: summary.receipt.localCheckCommands.map(displaySetupLaunchpadCommandForHuman),
    manualHandoffCommand: summary.receipt.manualHandoffCommand,
    displayManualHandoffCommand: displaySetupLaunchpadCommandForHuman(summary.receipt.manualHandoffCommand),
    hiddenBackendPolicy: summary.receipt.hiddenBackendPolicy,
    hiddenMessagingPolicy: summary.receipt.hiddenMessagingPolicy,
    releaseAfterSetup: ["/readiness --json", "/workflow m1 --json", "/acceptance --json", "/release --json"],
    safety: {
      receiptOnly: true,
      commandsNotExecuted: true,
      localTerminalOnly: true,
      backendHeavyHiddenByDefault: true,
      writes: false,
      startsServer: false,
      readsSecrets: false,
      liveNetwork: false,
      modelTurn: false
    }
  };
}

function displaySetupLaunchpadCommandForHuman(command: string): string {
  const display = displayChatCommandForHuman(command);
  return display.endsWith(" --json") ? display.slice(0, -" --json".length) : display;
}

/** The `flow` line of `/setup`: without OMEGA_MAINTAINER=1 it leaves out the readiness and release steps (OT-FIX-TUI-1-c). */
function formatSetupLaunchpadFlowLine(launchpad: ChatSetupLaunchpad): readonly string[] {
  const steps = launchpad.steps.filter((step) => step.copyable || step.state === "pending");
  const offered = steps.filter((step) => !isMaintainerCommandHidden(step.command));
  return offered.length === 0 && steps.length > 0
    ? []
    : [`    flow           ${offered.slice(0, 6).map((step) => step.displayCommand).join(" -> ")}`];
}

function setupStatusProviderConfigured(backend: string): boolean {
  return backend.trim().length > 0;
}

function setupStatusProviderDetail(backend: string, model: string): string {
  return chatProviderSetupDetail(backend, model);
}

export function formatSetupCheck(input: ChatSetupCheckInput): string {
  const commandCount = [input.commands.build, input.commands.test, input.commands.lint]
    .filter((command): command is string => command !== undefined && command.trim().length > 0)
    .length;
  const providerOk = setupStatusProviderConfigured(input.backend);
  const checks: ChatSetupCheck[] = [
    {
      name: "workspace",
      level: "required",
      ok: true,
      detail: input.workspaceRoot
    },
    {
      name: "provider",
      level: "recommended",
      ok: providerOk,
      detail: providerOk ? setupStatusProviderDetail(input.backend, input.model) : "no provider backend selected",
      ...(!providerOk ? { next: "run omega setup or set a provider backend when ready" } : {})
    },
    {
      name: "projectConfig",
      level: "recommended",
      ok: input.config.setup?.completedAt !== undefined,
      detail: input.config.setup?.completedAt ?? "not completed",
      ...(input.config.setup?.completedAt === undefined ? { next: CHAT_SETUP_BOOTSTRAP_WRITE_COMMAND } : {})
    },
    {
      name: "commands",
      level: "recommended",
      ok: commandCount > 0,
      detail: commandCount > 0
        ? [
            input.commands.build !== undefined ? `build=${input.commands.build}` : undefined,
            input.commands.test !== undefined ? `test=${input.commands.test}` : undefined,
            input.commands.lint !== undefined ? `lint=${input.commands.lint}` : undefined
          ].filter((value): value is string => value !== undefined).join(" · ")
        : "no build/test/lint command configured or detected",
      ...(commandCount === 0 ? { next: CHAT_SETUP_ANSWER_FILE_DRY_RUN_COMMAND } : {})
    },
    {
      name: "memoryLearning",
      level: "recommended",
      ok: input.learningEnabled,
      detail: input.learningEnabled ? "project learning on" : "project learning off",
      ...(!input.learningEnabled ? { next: "enable learning in project config when policy allows" } : {})
    },
    {
      name: "permissions",
      level: "required",
      ok: true,
      detail: input.preactionDeny ? "sandbox + approval gate + preaction-deny" : "sandbox + approval gate"
    },
    {
      name: "mcp",
      level: "recommended",
      ok: input.hasMcpServers,
      detail: input.hasMcpServers ? "configured" : "none yet — optional; /mcp add gives Omega extra tools",
      ...(!input.hasMcpServers ? { next: "/mcp add" } : {})
    }
  ];
  const requiredOk = checks.filter((check) => check.level === "required").every((check) => check.ok);
  const recommendedOk = checks.filter((check) => check.level === "recommended").every((check) => check.ok);
  const status = requiredOk && recommendedOk ? "ready" : requiredOk ? "needs-attention" : "blocked";
  const receipt = {
    protocol: "omega-chat-setup-check/v0",
    ok: requiredOk,
    status,
    project: input.projectId,
    workspace: input.workspaceRoot,
    configPath: input.configPath,
    backend: input.backend,
    model: input.model,
    checks,
    next: status === "ready" ? "omega chat" : CHAT_SETUP_BOOTSTRAP_WRITE_COMMAND
  };
  if (input.json) {
    return `${JSON.stringify({ setupCheck: receipt })}\n`;
  }
  const rows = checks.map((check) => {
    const marker = check.ok ? "✓" : check.level === "required" ? "!" : "•";
    const suffix = check.next !== undefined ? ` · next: ${check.next}` : "";
    return `    ${marker} ${check.level.padEnd(11)} ${check.name.padEnd(15)} ${check.detail}${suffix}`;
  });
  return [
    "",
    "  setup check:",
    `    status         ${status}`,
    `    receipt        ${receipt.protocol}`,
    `    config         ${input.configPath}`,
    ...rows,
    `    next           ${receipt.next}`,
    ""
  ].join("\n");
}

export interface ChatUsageStatusInput {
  readonly json: boolean;
  readonly turn: number;
  readonly historyMessages: number;
  readonly cost: { readonly outcomes?: TurnOutcomes; readonly inputTokens: number; readonly outputTokens: number; readonly usd: number; readonly priced: boolean; readonly unpricedReasons?: readonly string[] };
  readonly sentinel: SentinelStatus;
  readonly backgroundTasks: readonly ChatStatusBackgroundTask[];
  readonly health?: ChatHealthSnapshot;
}

export function formatUsageStatus(input: ChatUsageStatusInput): string {
  const background = backgroundTaskCounts(input.backgroundTasks);
  const usage = {
    turns: input.cost.outcomes?.submitted ?? input.turn,
    ...(input.cost.outcomes ? { outcomes: input.cost.outcomes } : {}),
    historyMessages: input.historyMessages,
    inputTokens: input.cost.inputTokens,
    outputTokens: input.cost.outputTokens,
    ...(input.cost.priced ? { usd: Number(input.cost.usd.toFixed(4)) } : {}),
    sentinel: {
      level: input.sentinel.level,
      totalTokens: input.sentinel.totalTokens,
      totalCostUsd: Number(input.sentinel.totalCostUsd.toFixed(6))
    },
    backgroundTasks: background,
    ...(input.health !== undefined ? {
      health: input.health,
      sharedHealth: buildChatSharedHealthRef(input.health)
    } : {})
  };
  if (input.json) {
    return `${JSON.stringify({ usage })}\n`;
  }
  const cost = `${input.cost.inputTokens} tok in · ${input.cost.outputTokens} out` +
    (input.cost.priced ? ` · ~$${input.cost.usd.toFixed(2)}` : ` · ${unpricedCostReason(input.cost) ?? "price unknown"}`);
  return [
    "",
    "  usage:",
    input.cost.outcomes ? `    ${outcomeLine(input.cost.outcomes)} · ${input.historyMessages} messages` : `    turns/messages    : ${input.turn} / ${input.historyMessages}`,
    `    tokens/cost       : ${cost}`,
    `    sentinel          : ${input.sentinel.level} · ${input.sentinel.summary}`,
    `    background tasks  : ${background.running} running · ${background.done} done · ${background.failed} failed · ${background.stale} stale · ${background.cancelled} cancelled`,
    ...(input.health !== undefined ? [`    health            : ${input.health.status} · ${input.health.healthId}`] : []),
    ""
  ].join("\n");
}

export interface ChatModelsStatusInput {
  readonly json: boolean;
  readonly model: string;
  readonly providerId: string;
  readonly backend: string;
  readonly switchable: boolean;
}

export function formatModelsStatus(input: ChatModelsStatusInput): string {
  const status = {
    model: input.model,
    provider: input.providerId,
    backend: input.backend,
    switchable: input.switchable,
    switchCommand: input.switchable ? "/model <name>" : undefined
  };
  if (input.json) {
    return `${JSON.stringify({ models: status })}\n`;
  }
  return [
    "",
    "  models:",
    `    current   : ${input.model}`,
    `    provider  : ${input.providerId}`,
    `    backend   : ${input.backend}`,
    `    switch    : ${input.switchable ? "/model <name>" : "needs a Connect backend"}`,
    ""
  ].join("\n");
}

export interface ChatContextSnapshotInput {
  readonly sessionId: string;
  readonly projectId: string;
  readonly workspaceRoot: string;
  readonly model: string;
  readonly providerId: string;
  readonly history: readonly Message[];
  readonly pinnedContexts: readonly ChatPinnedContextStatus[];
  readonly backgroundTasks: readonly ChatStatusBackgroundTask[];
  readonly tools: readonly ToolDefinition[];
  readonly mcpToolNames: ReadonlySet<string>;
  readonly operator: ChatOperatorSnapshot;
}

/** the transcript's turns, under a symbol key so /context --json keeps its bytes; the human history line reads it. */
export const CONTEXT_TRANSCRIPT_TURNS: unique symbol = Symbol("omega.context.transcriptTurns");

export interface ChatContextSnapshot {
  readonly [CONTEXT_TRANSCRIPT_TURNS]?: TranscriptTurnCount;
  readonly protocol: "omega-chat-context/v0";
  readonly sessionId: string;
  readonly projectId: string;
  readonly workspace: string;
  readonly model: string;
  readonly provider: string;
  readonly historyMessages: number;
  readonly userTurns: number;
  readonly assistantTurns: number;
  readonly lastUser?: string;
  readonly lastAssistant?: string;
  readonly pinnedContexts: readonly {
    readonly path: string;
    readonly mode: ChatPinnedContextStatus["mode"];
    readonly source: "/add" | "/read-only";
    readonly addedAt?: string;
  }[];
  readonly sourceRefs: readonly ChatContextSourceRef[];
  readonly budget: ChatContextBudget;
  readonly omitted: readonly ChatContextOmission[];
  readonly contextPack: ChatContextPackRepair;
  readonly tools: { readonly total: number; readonly mcp: number; readonly readOnly: number };
  readonly backgroundTasks: readonly JsonObject[];
  readonly operator: ChatOperatorSnapshot;
  readonly workflow?: ChatWorkflowCockpitSummary;
}

export interface ChatContextSourceRef {
  readonly id: string;
  readonly kind: "session-history" | "pinned-context" | "tool-inventory" | "background-task" | "operator-state";
  readonly source: string;
  readonly label: string;
  readonly path?: string;
  readonly mode?: ChatPinnedContextStatus["mode"];
  readonly addedAt?: string;
  readonly role?: "user" | "assistant";
  readonly chars?: number;
  readonly count?: number;
}

export interface ChatContextBudget {
  readonly historyMessages: number;
  readonly historyChars: number;
  readonly estimatedHistoryTokens: number;
  readonly pinnedContexts: number;
  readonly sourceRefs: number;
  readonly toolDefinitions: number;
  readonly backgroundTasks: number;
  readonly omittedItems: number;
  readonly snapshotPreviewChars: number;
  readonly hardLimits: {
    readonly pinnedFileMaxLines: number;
    readonly pinnedDirectoryMaxEntries: number;
  };
}

export interface ChatContextOmission {
  readonly kind: "history-preview" | "content-preview";
  readonly reason: string;
  readonly count: number;
}

export interface ChatContextPackRepair {
  readonly protocol: "omega-chat-context-pack/v0";
  readonly status: "ready" | "needs-context" | "needs-repair";
  readonly repairLinks: readonly ChatContextRepairLink[];
  readonly next: string;
}

export interface ChatContextRepairLink {
  readonly id: string;
  readonly effect: "copy" | "refresh" | "pin" | "drop" | "compact" | "inspect";
  readonly command: string;
  readonly reason: string;
  readonly sourceRefId?: string;
  readonly path?: string;
}

export function buildContextSnapshot(input: ChatContextSnapshotInput): ChatContextSnapshot {
  const userMessages = input.history.filter((message) => message.role === "user");
  const assistantMessages = input.history.filter((message) => message.role === "assistant");
  const lastUserMessage = userMessages.at(-1);
  const lastAssistantMessage = assistantMessages.at(-1);
  const lastUser = contentPreview(lastUserMessage?.content);
  const lastAssistant = contentPreview(lastAssistantMessage?.content);
  const pinnedContexts = input.pinnedContexts.map((pin) => ({
    path: pin.path,
    mode: pin.mode,
    source: pin.mode === "read-only" ? "/read-only" as const : "/add" as const,
    ...(pin.addedAt !== undefined ? { addedAt: pin.addedAt } : {})
  }));
  const omitted = contextOmissions(input.history, lastUserMessage, lastAssistantMessage);
  const sourceRefs = contextSourceRefs(input, lastUserMessage, lastAssistantMessage);
  const contextPack = buildContextPackRepair({
    pinnedContexts,
    omitted,
    sourceRefs,
    backgroundTasks: input.backgroundTasks
  });
  const snapshotPreviewChars = [lastUser, lastAssistant].reduce((total, preview) => total + (preview?.length ?? 0), 0);
  const historyChars = input.history.reduce((total, message) => total + contentCharLength(message.content), 0);
  return {
    [CONTEXT_TRANSCRIPT_TURNS]: countTranscriptTurns(input.history),
    protocol: "omega-chat-context/v0",
    sessionId: input.sessionId,
    projectId: input.projectId,
    workspace: input.workspaceRoot,
    model: input.model,
    provider: input.providerId,
    historyMessages: input.history.length,
    userTurns: userMessages.length,
    assistantTurns: assistantMessages.length,
    ...(lastUser !== undefined ? { lastUser } : {}),
    ...(lastAssistant !== undefined ? { lastAssistant } : {}),
    pinnedContexts,
    sourceRefs,
    budget: {
      historyMessages: input.history.length,
      historyChars,
      estimatedHistoryTokens: Math.ceil(historyChars / 4),
      pinnedContexts: input.pinnedContexts.length,
      sourceRefs: sourceRefs.length,
      toolDefinitions: input.tools.length,
      backgroundTasks: input.backgroundTasks.length,
      omittedItems: omitted.reduce((total, item) => total + item.count, 0),
      snapshotPreviewChars,
      hardLimits: {
        pinnedFileMaxLines: 400,
        pinnedDirectoryMaxEntries: 60
      }
    },
    omitted,
    contextPack,
    tools: {
      total: input.tools.length,
      mcp: input.mcpToolNames.size,
      readOnly: input.tools.filter((tool) => tool.annotations?.readOnly === true).length
    },
    backgroundTasks: input.backgroundTasks.map(taskSnapshot),
    operator: input.operator
  };
}

/**
 * (b): the memory blocks `/context` lists. `blocks: undefined` means the store has no `listBlocks` (or, with
 * `error`, that reading them threw); omega chat pins no block into the model prompt, so each block reports `inPrompt: false`.
 */
export interface ChatContextMemoryBlocks {
  readonly projectId: string;
  readonly blocks: readonly MemoryBlock[] | undefined;
  readonly error?: string;
  /** present when the chat sends the project blocks each turn (or names what turned that off). */
  readonly send?: ChatMemoryBlockSendSetting;
}

export interface ChatContextMemoryBlockView {
  readonly id: string;
  readonly scope: MemoryBlock["scope"];
  readonly label: string;
  readonly version: number;
  readonly chars: number;
  readonly limit?: number;
  readonly content: string;
  readonly inPrompt: boolean;
  /** the block's estimated tokens in the turn's prompt, when the chat sends blocks. */
  readonly tokens?: number;
}

export function formatContextSnapshot(snapshot: ChatContextSnapshot, json: boolean, memoryBlocks?: ChatContextMemoryBlocks): string {
  if (json) {
    if (memoryBlocks === undefined) {
      return `${JSON.stringify({ context: snapshot })}\n`;
    }
    return `${JSON.stringify({
      context: snapshot,
      memoryBlocks: memoryBlocks.blocks === undefined ? null : memoryBlocks.send !== undefined ? contextMemoryBlockSendViews(memoryBlocks.blocks, memoryBlocks.send) : memoryBlocks.blocks.map(contextMemoryBlockView),
      ...(memoryBlocks.error !== undefined ? { memoryBlocksError: memoryBlocks.error } : {})
    })}\n`;
  }
  return `${renderContextSnapshotText(snapshot, memoryBlocks)}\n`;
}

function contextMemoryBlockView(block: MemoryBlock): ChatContextMemoryBlockView {
  return {
    id: block.id,
    scope: block.scope,
    label: block.label,
    version: block.version,
    chars: block.content.length,
    ...(block.limit !== undefined ? { limit: block.limit } : {}),
    content: block.content,
    inPrompt: false
  };
}

function renderContextMemoryBlockLines(memoryBlocks: ChatContextMemoryBlocks): string[] {
  if (memoryBlocks.error !== undefined) {
    return [`    memory blocks    : read failed · ${escapeContextControlChars(memoryBlocks.error)}`];
  }
  if (memoryBlocks.blocks === undefined) {
    return ["    memory blocks    : not readable from this store"];
  }
  const project = escapeContextControlChars(memoryBlocks.projectId);
  if (memoryBlocks.blocks.length === 0) {
    return [`    memory blocks    : 0 for project ${project} · create one with omega memory block create`];
  }
  if (memoryBlocks.send !== undefined) {
    return renderContextMemoryBlockSendLines(memoryBlocks.blocks, memoryBlocks.send, project);
  }
  return [
    `    memory blocks    : ${memoryBlocks.blocks.length} for project ${project} · not sent to the model (omega chat pins no blocks)`,
    ...memoryBlocks.blocks.map((block) => {
      const size = block.limit !== undefined ? `${block.content.length}/${block.limit}` : `${block.content.length}`;
      const name = escapeContextControlChars(`${block.scope}/${block.label}`);
      return `      ${name} v${block.version} ${size} chars  ${escapeContextControlChars(block.content)}`;
    })
  ];
}

/** JSON-style escapes for C0/C1 controls, DEL and the U+2028/U+2029 separators, so a block prints on one line. */
function escapeContextControlChars(value: string): string {
  let out = "";
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029) {
      out += ch === "\n" ? "\\n" : ch === "\t" ? "\\t" : ch === "\r" ? "\\r" : `\\u${code.toString(16).padStart(4, "0")}`;
    } else {
      out += ch;
    }
  }
  return out;
}

/** The history line; after a fold it says, in turns, what is written out and what the summary holds. */
function contextHistoryLine(snapshot: ChatContextSnapshot): string {
  const turns = snapshot[CONTEXT_TRANSCRIPT_TURNS];
  if (turns === undefined || turns.summaries === 0) {
    return `    history          : ${snapshot.userTurns} user turn(s), ${snapshot.assistantTurns} assistant turn(s), ${snapshot.historyMessages} message(s)`;
  }
  const folded = turns.uncountedSummaries === 0 ? `${turns.summarized} earlier turn${turns.summarized === 1 ? "" : "s"}` : "earlier turns";
  return `    history          : ${turns.live} turn${turns.live === 1 ? "" : "s"} as written, plus a summary of ${folded} · /history shows it`;
}

export function renderContextSnapshotText(snapshot: ChatContextSnapshot, memoryBlocks?: ChatContextMemoryBlocks): string {
  return [
    "",
    "  context:",
    `    session/project  : ${snapshot.sessionId} / ${snapshot.projectId}`,
    `    workspace        : ${snapshot.workspace}`,
    `    model/provider   : ${snapshot.model} / ${snapshot.provider}`,
    contextHistoryLine(snapshot),
    `    pinned context   : ${snapshot.pinnedContexts.length} item(s)`,
    ...(memoryBlocks !== undefined ? renderContextMemoryBlockLines(memoryBlocks) : []),
    `    source refs      : ${snapshot.sourceRefs.length} ref(s), ${snapshot.budget.omittedItems} omitted preview item(s)`,
    `    budget estimate  : ~${snapshot.budget.estimatedHistoryTokens} history token(s), ${snapshot.budget.historyChars} char(s)`,
    `    context pack     : ${snapshot.contextPack.status} · ${snapshot.contextPack.next}`,
    ...(snapshot.workflow !== undefined ? [`    last turn        : ${formatWorkflowCockpitSummaryForUser(snapshot.workflow)}`] : []),
    `    tools            : ${snapshot.tools.total} total · ${snapshot.tools.readOnly} read-only · ${snapshot.tools.mcp} MCP`,
    `    background       : ${snapshot.backgroundTasks.length} task(s)`,
    `    operator         : ${formatOperatorOneLine(snapshot.operator)}`,
    ...(snapshot.pinnedContexts.length > 0 ? snapshot.pinnedContexts.map((pin) => `      ${pin.mode.padEnd(9)} ${pin.path} (${pin.source})`) : []),
    ...(snapshot.contextPack.repairLinks.length > 0
      ? [
          "    repair links:",
          ...snapshot.contextPack.repairLinks.slice(0, 6).map((link) => `      ${link.command.padEnd(22)} ${link.reason}`)
        ]
      : []),
    ...(snapshot.lastUser !== undefined ? [`    last user        : ${snapshot.lastUser}`] : []),
    ...(snapshot.lastAssistant !== undefined ? [`    last assistant   : ${snapshot.lastAssistant}`] : [])
  ].join("\n");
}

function buildContextPackRepair(input: {
  readonly pinnedContexts: readonly ChatContextSnapshot["pinnedContexts"][number][];
  readonly omitted: readonly ChatContextOmission[];
  readonly sourceRefs: readonly ChatContextSourceRef[];
  readonly backgroundTasks: readonly ChatStatusBackgroundTask[];
}): ChatContextPackRepair {
  const repairLinks: ChatContextRepairLink[] = [
    {
      id: "context:copy",
      effect: "copy",
      command: "/copy-context --json",
      reason: "copy current source refs and budget evidence for handoff"
    },
    {
      id: "context:refresh-map",
      effect: "refresh",
      command: "/map-refresh --json",
      reason: "refresh file/symbol map before repairing pinned context"
    }
  ];
  if (input.pinnedContexts.length === 0) {
    repairLinks.push(
      {
        id: "context:pin-editable",
        effect: "pin",
        command: "/add <path>",
        reason: "pin a file or directory the next turn should edit"
      },
      {
        id: "context:pin-readonly",
        effect: "pin",
        command: "/read-only <path>",
        reason: "pin reference-only context for grounded answers"
      }
    );
  } else {
    input.pinnedContexts.slice(0, 5).forEach((pin, index) => {
      repairLinks.push({
        id: `context:drop-pin:${index}`,
        effect: "drop",
        command: `/drop ${pin.path}`,
        reason: "remove this pin if it is stale, too broad, or no longer relevant",
        sourceRefId: `pin:${index}`,
        path: pin.path
      });
    });
  }
  if (input.omitted.some((item) => item.kind === "history-preview")) {
    repairLinks.push({
      id: "context:compact-history",
      effect: "compact",
      command: "/compact",
      reason: "summarize older transcript context when history pressure is high"
    });
  }
  if (input.omitted.some((item) => item.kind === "content-preview")) {
    repairLinks.push({
      id: "context:inspect-json",
      effect: "inspect",
      command: "/context --json",
      reason: "inspect full typed omission metadata for shortened previews"
    });
  }
  if (input.backgroundTasks.length > 0 || input.sourceRefs.some((ref) => ref.kind === "background-task")) {
    repairLinks.push({
      id: "context:inspect-tasks",
      effect: "inspect",
      command: "/tasks --json",
      reason: "inspect background artifacts before merging them into the main context"
    });
  }
  const needsContext = input.pinnedContexts.length === 0;
  const needsRepair = input.omitted.length > 0 || input.backgroundTasks.some((task) => task.status === "stale" || task.status === "failed");
  const status = needsRepair ? "needs-repair" : needsContext ? "needs-context" : "ready";
  return {
    protocol: "omega-chat-context-pack/v0",
    status,
    repairLinks,
    next: status === "ready" ? "/context" : repairLinks[2]?.command ?? repairLinks[0]?.command ?? "/context"
  };
}

function contextSourceRefs(
  input: ChatContextSnapshotInput,
  lastUserMessage: Message | undefined,
  lastAssistantMessage: Message | undefined
): ChatContextSourceRef[] {
  const refs: ChatContextSourceRef[] = [];
  if (lastUserMessage !== undefined) {
    refs.push({
      id: "history:last-user",
      kind: "session-history",
      source: "session-transcript",
      label: "latest user turn preview",
      role: "user",
      chars: contentCharLength(lastUserMessage.content)
    });
  }
  if (lastAssistantMessage !== undefined) {
    refs.push({
      id: "history:last-assistant",
      kind: "session-history",
      source: "session-transcript",
      label: "latest assistant turn preview",
      role: "assistant",
      chars: contentCharLength(lastAssistantMessage.content)
    });
  }
  input.pinnedContexts.forEach((pin, index) => {
    refs.push({
      id: `pin:${index}`,
      kind: "pinned-context",
      source: pin.mode === "read-only" ? "/read-only" : "/add",
      label: `${pin.mode} pinned context`,
      path: pin.path,
      mode: pin.mode,
      ...(pin.addedAt !== undefined ? { addedAt: pin.addedAt } : {})
    });
  });
  refs.push({
    id: "tools:inventory",
    kind: "tool-inventory",
    source: "registered-tools",
    label: `${input.tools.length} tool definition(s), ${input.mcpToolNames.size} via MCP`,
    count: input.tools.length
  });
  if (input.backgroundTasks.length > 0) {
    refs.push({
      id: "background:tasks",
      kind: "background-task",
      source: "durable-task-metadata",
      label: `${input.backgroundTasks.length} background task(s)`,
      count: input.backgroundTasks.length
    });
  }
  refs.push({
    id: "operator:state",
    kind: "operator-state",
    source: "chat-operator-controls",
    label: formatOperatorOneLine(input.operator)
  });
  return refs;
}

function contextOmissions(
  history: readonly Message[],
  lastUserMessage: Message | undefined,
  lastAssistantMessage: Message | undefined
): ChatContextOmission[] {
  const omitted: ChatContextOmission[] = [];
  const previewedMessages = (lastUserMessage === undefined ? 0 : 1) + (lastAssistantMessage === undefined ? 0 : 1);
  const hiddenHistoryMessages = Math.max(0, history.length - previewedMessages);
  if (hiddenHistoryMessages > 0) {
    omitted.push({
      kind: "history-preview",
      reason: "/context previews latest user/assistant only; full transcript remains carried into model turns",
      count: hiddenHistoryMessages
    });
  }
  const truncatedPreviews = [lastUserMessage, lastAssistantMessage]
    .filter((message): message is Message => message !== undefined)
    .filter((message) => oneLineContent(message.content).length > 120).length;
  if (truncatedPreviews > 0) {
    omitted.push({
      kind: "content-preview",
      reason: "long latest-turn content is shortened in the snapshot preview",
      count: truncatedPreviews
    });
  }
  return omitted;
}

function contentPreview(content: unknown): string | undefined {
  const oneLine = oneLineContent(content);
  if (oneLine.length === 0) {
    return undefined;
  }
  return truncateOneLine(oneLine, 120);
}

function oneLineContent(content: unknown): string {
  if (typeof content !== "string") {
    return "";
  }
  return content.replace(/\s+/g, " ").trim();
}

function contentCharLength(content: unknown): number {
  if (typeof content === "string") {
    return content.length;
  }
  if (content === undefined || content === null) {
    return 0;
  }
  try {
    return JSON.stringify(content).length;
  } catch {
    return String(content).length;
  }
}

export function formatProcessStatus(input: {
  readonly json: boolean;
  readonly turn: number;
  readonly backgroundTasks: readonly ChatStatusBackgroundTask[];
  readonly workflow?: ChatWorkflowCockpitSummary;
}): string {
  const tasks = input.backgroundTasks.map(taskSnapshot);
  const backgroundCounts = backgroundTaskCounts(input.backgroundTasks);
  if (input.json) {
    return `${JSON.stringify({
      ps: {
        foreground: { turn: input.turn, status: "idle" },
        background: tasks,
        backgroundCounts,
        commands: { inspect: "/tasks --json", cancel: "/cancel-task <id>", merge: "/merge-task <id>" },
        ...(input.workflow !== undefined ? { workflow: input.workflow } : {})
      }
    })}\n`;
  }
  const workflow = input.workflow !== undefined
    ? `    workflow    ${formatWorkflowCockpitSummary(input.workflow)}\n`
    : "";
  if (tasks.length === 0) {
    return `\n  ps:\n    foreground  idle after ${input.turn} turn(s)\n${workflow}    background  none\n`;
  }
  const rows = tasks.map((task) => {
    const cancel = task.status === "running" || task.status === "stale" ? ` · /cancel-task ${String(task.id)}` : "";
    return `    ${String(task.id).padEnd(6)} ${String(task.status).padEnd(9)} ${String(task.agent)} · ${String(task.task)}${cancel}`;
  }).join("\n");
  return `\n  ps:\n    foreground  idle after ${input.turn} turn(s)\n${workflow}    background  ${backgroundCounts.running} running · ${backgroundCounts.done} done · ${backgroundCounts.failed} failed · ${backgroundCounts.stale} stale · ${backgroundCounts.cancelled} cancelled:\n${rows}\n`;
}

export function formatAgentControlStatus(input: {
  readonly json: boolean;
  readonly mainAgentId: string;
  readonly model: string;
  readonly activeAgent: string | undefined;
  readonly subagents: readonly ChatSubAgentStatusDescriptor[];
  readonly workflow?: ChatWorkflowCockpitSummary;
}): string {
  const status = {
    protocol: AGENT_CONTROL_PROTOCOL,
    main: input.mainAgentId,
    model: input.model,
    preferred: input.activeAgent ?? "main",
    lanes: input.subagents.map((agent) => ({ id: agent.id, name: agent.name, scope: agent.scope })),
    ...(input.workflow !== undefined ? { workflow: input.workflow } : {})
  };
  if (input.json) {
    return `${JSON.stringify({ agent: status })}\n`;
  }
  const lanes = status.lanes.map((lane) => `    ${lane.id.padEnd(10)} ${lane.scope.padEnd(9)} ${lane.name}`).join("\n");
  const workflow = input.workflow !== undefined
    ? `    workflow   ${formatWorkflowCockpitSummary(input.workflow)}\n`
    : "";
  return `\n  agent:\n    main       ${status.main} · ${input.model}\n    preferred  ${status.preferred}\n${workflow}${lanes}\n`;
}

export interface ChatCapabilityPosture {
  readonly source: string;
  readonly trust: string;
  readonly access: string;
  readonly risk: string;
  readonly liveProbe: string;
  readonly modelTurn: false;
}

export interface ChatCapabilityPostureRow extends ChatCapabilityPosture {
  readonly id: string;
  readonly label: string;
  readonly enabled: boolean;
  readonly command?: string;
}

function commandOnlyCapabilityPosture(source: string): ChatCapabilityPosture {
  return {
    source,
    trust: "local",
    access: "read-only status",
    risk: "low",
    liveProbe: "none",
    modelTurn: false
  };
}

function integrationPostureRows(
  kind: "apps" | "plugins",
  input: {
    readonly workspaceRoot: string;
    readonly mcpServerCount: number;
    readonly mcpToolCount: number;
  }
): readonly ChatCapabilityPostureRow[] {
  if (kind === "apps") {
    return [
      {
        id: "terminal-chat",
        label: "Terminal chat",
        enabled: true,
        command: "/apps",
        ...commandOnlyCapabilityPosture("builtin-chat")
      },
      {
        id: "workspace-sandbox",
        label: "Workspace sandbox",
        enabled: input.workspaceRoot.length > 0,
        command: "/sandbox --json",
        ...commandOnlyCapabilityPosture("local-sandbox")
      },
      {
        id: "mcp-bridge",
        label: "MCP bridge",
        enabled: input.mcpServerCount > 0 || input.mcpToolCount > 0,
        command: "/mcp --json",
        source: "project-mcp-config",
        trust: "human-review",
        access: "tool metadata",
        risk: "medium",
        liveProbe: "none by default",
        modelTurn: false
      }
    ];
  }
  return [
    {
      id: "builtin-tools",
      label: "Built-in governed tools",
      enabled: true,
      command: "/tools --builtin --json",
      ...commandOnlyCapabilityPosture("builtin-chat")
    },
    {
      id: "project-slash-manifests",
      label: "Project slash manifests",
      enabled: true,
      command: "/commands --json",
      source: "workspace",
      trust: "human-review",
      access: "command metadata",
      risk: "low",
      liveProbe: "none",
      modelTurn: false
    },
    {
      id: "mcp-tools-after-restart",
      // W1-09 — `/mcp reconnect <name>` hot-bridges MCP tools into the RUNNING session (the id
      // stays stable for receipt consumers). REVIEW-20 — that command exists only in the
      // interactive TUI; this row renders on both surfaces, so the label says so.
      label: "MCP tools — /mcp reconnect <name> loads live (interactive TUI); next start elsewhere",
      enabled: input.mcpServerCount > 0 || input.mcpToolCount > 0,
      command: "/mcp --json",
      source: "project-mcp-config",
      trust: "human-review",
      access: "tool metadata",
      risk: "medium",
      liveProbe: "none by default",
      modelTurn: false
    }
  ];
}

function skillPostureRows(input: Omit<ChatSkillsStatusInput, "json">): readonly ChatCapabilityPostureRow[] {
  return [
    {
      id: "learned-conventions",
      label: "Stored conventions",
      enabled: input.learningEnabled,
      command: "/learned --json",
      source: "project-memory",
      trust: "project-scoped",
      access: "read/write via governed correction",
      risk: "medium",
      liveProbe: "none",
      modelTurn: false
    },
    {
      id: "causal-attribution",
      label: "Causal attribution",
      enabled: input.whyAvailable,
      command: "/why --json",
      source: "last-run trace",
      trust: "local",
      access: "read-only status",
      risk: "low",
      liveProbe: "none",
      modelTurn: false
    },
    {
      id: "tool-search",
      label: "Tool search",
      enabled: input.toolSearchEnabled,
      command: "/tools --json",
      source: "runtime-tools",
      trust: "local",
      access: "read-only status",
      risk: "low",
      liveProbe: "none",
      modelTurn: false
    },
    {
      id: "subagents",
      label: "Subagents",
      enabled: input.subagents.length > 0,
      command: "/agents --json",
      source: "chat-team-surface",
      trust: "human-review",
      access: "delegation routes",
      risk: "medium",
      liveProbe: "none",
      modelTurn: false
    },
    {
      id: "recursive-self-improvement",
      label: "Recursive self-improvement",
      enabled: input.rsiEnabled,
      command: "/autonomy --json",
      source: "runtime-organs",
      trust: "human-review",
      access: "capability status",
      risk: "high",
      liveProbe: "none",
      modelTurn: false
    },
    {
      id: "runtime-tool-forge",
      label: "Runtime tool forge",
      enabled: input.forgeEnabled,
      command: "/autonomy --json",
      source: "runtime-organs",
      trust: "human-review",
      access: "capability status",
      risk: "high",
      liveProbe: "none",
      modelTurn: false
    },
    {
      id: "flagship-organs",
      label: "Flagship organs",
      enabled: input.flagshipOrgans,
      command: "/autonomy --json",
      source: "runtime-organs",
      trust: "human-review",
      access: "capability status",
      risk: "high",
      liveProbe: "none",
      modelTurn: false
    }
  ];
}

function formatPostureOneLine(posture: ChatCapabilityPosture): string {
  return `source=${posture.source} · trust=${posture.trust} · access=${posture.access} · risk=${posture.risk} · live=${posture.liveProbe} · modelTurn=false`;
}

function formatPostureRow(row: ChatCapabilityPostureRow): string {
  const command = row.command !== undefined ? ` · ${row.command}` : "";
  return `    ${(row.enabled ? "on" : "off").padEnd(3)} ${row.id.padEnd(28)} ${row.source.padEnd(18)} ${row.trust.padEnd(12)} ${row.risk.padEnd(6)} ${row.liveProbe}${command}`;
}

/** Themed posture row — pad each field RAW, then colorize, so visible columns stay aligned with color on. */
function formatPostureRowStyled(row: ChatCapabilityPostureRow, s: ChatStyle): string {
  const dot = row.enabled ? s.success("●") : s.muted("·");
  const state = (row.enabled ? s.success("on ") : s.muted("off"));
  const command = row.command !== undefined ? ` · ${s.muted(row.command)}` : "";
  return `    ${dot} ${state} ${s.accent(row.id.padEnd(26))} ${s.muted(row.source.padEnd(18))} ${s.muted(row.trust.padEnd(12))} ${s.muted(row.risk.padEnd(6))} ${s.dim(row.liveProbe)}${command}`;
}

/** Themed `key   value` summary line — pad the KEY raw, then muted-wrap, so the value column aligns with color on. */
function styledKv(s: ChatStyle, key: string, value: string, keyWidth = 18): string {
  return `    ${s.muted(key.padEnd(keyWidth))} ${value}`;
}

/** `on`/`off` rendered as a success/muted token (visible width unchanged). */
function onOff(s: ChatStyle, enabled: boolean): string {
  return enabled ? s.success("on") : s.muted("off");
}

export function formatIntegrationStatus(kind: "apps" | "plugins", input: {
  readonly json: boolean;
  readonly workspaceRoot: string;
  readonly mcpServerCount: number;
  readonly mcpToolCount: number;
  readonly notes: readonly string[];
  readonly color?: boolean;
  readonly width?: number;
}): string {
  const posture = commandOnlyCapabilityPosture("builtin-chat");
  const surfaces = integrationPostureRows(kind, input);
  const status = {
    protocol: kind === "apps" ? "omega-chat-apps/v0" : "omega-chat-plugins/v0",
    workspace: input.workspaceRoot,
    mcpServers: input.mcpServerCount,
    mcpTools: input.mcpToolCount,
    posture,
    surfaces,
    notes: input.notes,
    safety: {
      noServerStart: true,
      noSecretReads: true,
      noLiveNetwork: true,
      modelTurn: false
    },
    next: kind === "apps"
      ? ["/capabilities --json", "/tools --json", "/mcp --json"]
      : ["/commands --json", "/tools --json", "/mcp --json"]
  };
  if (input.json) {
    return `${JSON.stringify({ [kind]: status })}\n`;
  }
  const s = chatStyle(input.color === true);
  const width = Math.min(input.width ?? 60, 60);
  return [
    "",
    `  ${sectionRule(`${kind} · ${surfaces.length} surface(s)`, width, s)}`,
    styledKv(s, "receipt", s.muted(status.protocol), 11),
    styledKv(s, "posture", formatPostureOneLine(posture), 11),
    styledKv(s, "workspace", s.muted(input.workspaceRoot), 11),
    styledKv(s, "mcp", `${input.mcpServerCount} server(s) · ${input.mcpToolCount} bridged tool(s)`, 11),
    "",
    ...surfaces.map((row) => formatPostureRowStyled(row, s)),
    ...input.notes.map((note) => `    ${s.muted(`• ${note}`)}`),
    "",
    `  ${s.muted(status.next.join("  ·  "))}`,
    ""
  ].join("\n");
}

export function formatHooksStatus(input: {
  readonly json: boolean;
  readonly preactionDeny: boolean;
  readonly approvals: readonly string[];
  readonly extraReadDirs: readonly string[];
  readonly statusline: boolean;
  readonly color?: boolean;
  readonly width?: number;
}): string {
  const posture = commandOnlyCapabilityPosture("builtin-chat");
  const surfaces: readonly ChatCapabilityPostureRow[] = [
    { id: "tool-approval", label: "Tool approval", enabled: true, command: "/permissions --json", ...commandOnlyCapabilityPosture("approval-gate") },
    { id: "file-diff-review", label: "File diff review", enabled: true, command: "/diff --json", ...commandOnlyCapabilityPosture("approval-gate") },
    { id: "context-rot-detector", label: "Context rot detector", enabled: true, command: "/health --json", ...commandOnlyCapabilityPosture("health-surface") },
    { id: "preaction-deny", label: "Preaction deny", enabled: input.preactionDeny, command: "/permissions --json", ...commandOnlyCapabilityPosture("safety-config") },
    { id: "statusline", label: "Statusline", enabled: input.statusline, command: "/statusline --json", ...commandOnlyCapabilityPosture("terminal-preferences") }
  ];
  const status = {
    protocol: "omega-chat-hooks/v0",
    toolApproval: true,
    fileDiffReview: true,
    contextRotDetector: true,
    preactionDeny: input.preactionDeny,
    sessionApprovals: input.approvals,
    extraReadDirs: input.extraReadDirs,
    statusline: input.statusline,
    posture,
    surfaces,
    safety: {
      noServerStart: true,
      noSecretReads: true,
      noLiveNetwork: true,
      modelTurn: false
    }
  };
  if (input.json) {
    return `${JSON.stringify({ hooks: status })}\n`;
  }
  const s = chatStyle(input.color === true);
  const width = Math.min(input.width ?? 60, 60);
  const kw = 17;
  return [
    "",
    `  ${sectionRule(`hooks · ${surfaces.length} surface(s)`, width, s)}`,
    styledKv(s, "receipt", s.muted(status.protocol), kw),
    styledKv(s, "posture", formatPostureOneLine(posture), kw),
    styledKv(s, "tool approval", onOff(s, true), kw),
    styledKv(s, "file diff review", onOff(s, true), kw),
    styledKv(s, "context rot", onOff(s, true), kw),
    styledKv(s, "preaction-deny", onOff(s, input.preactionDeny), kw),
    styledKv(s, "approvals", input.approvals.length > 0 ? input.approvals.join(", ") : s.muted("none"), kw),
    styledKv(s, "extra read dirs", input.extraReadDirs.length > 0 ? input.extraReadDirs.join(", ") : s.muted("none"), kw),
    styledKv(s, "statusline", onOff(s, input.statusline), kw),
    "",
    ...surfaces.map((row) => formatPostureRowStyled(row, s)),
    ""
  ].join("\n");
}

export function formatIdeStatus(input: { readonly json: boolean; readonly workspaceRoot: string; readonly keymap: ChatKeymapMode; readonly vimMode: boolean }): string {
  const posture = commandOnlyCapabilityPosture("builtin-chat");
  const surfaces: readonly ChatCapabilityPostureRow[] = [
    { id: "terminal-bridge", label: "Terminal bridge", enabled: true, command: "/terminal-setup --json", ...commandOnlyCapabilityPosture("terminal") },
    { id: "keymap", label: "Keymap", enabled: true, command: "/keymap --json", ...commandOnlyCapabilityPosture("terminal-preferences") },
    { id: "vim-mode", label: "Vim mode", enabled: input.vimMode, command: "/vim --json", ...commandOnlyCapabilityPosture("terminal-preferences") }
  ];
  const status = {
    protocol: "omega-chat-ide/v0",
    bridge: "terminal",
    workspace: input.workspaceRoot,
    keymap: input.keymap,
    vimMode: input.vimMode,
    posture,
    surfaces,
    safety: {
      noServerStart: true,
      noSecretReads: true,
      noLiveNetwork: true,
      modelTurn: false
    }
  };
  if (input.json) {
    return `${JSON.stringify({ ide: status })}\n`;
  }
  return [
    "",
    "  ide:",
    `    receipt    ${status.protocol}`,
    `    posture    ${formatPostureOneLine(posture)}`,
    "    bridge     terminal chat",
    `    workspace  ${input.workspaceRoot}`,
    `    keymap     ${input.keymap}`,
    `    vim        ${input.vimMode ? "on" : "off"}`,
    "    surfaces:",
    ...surfaces.map(formatPostureRow),
    ""
  ].join("\n");
}

export interface ChatAgentsStatusInput {
  readonly json: boolean;
  readonly mainAgentId: string;
  readonly model: string;
  readonly delegateToolEnabled: boolean;
  readonly manualSubagents: readonly ChatSubAgentStatusDescriptor[];
  readonly backgroundTasks: readonly ChatStatusBackgroundTask[];
  readonly commandReference?: ChatTeamCommandReference;
  readonly fileInventory?: ChatAgentFileInventory;
  readonly workflow?: ChatWorkflowCockpitSummary;
}

export function formatAgentsStatus(input: ChatAgentsStatusInput): string {
  const agents = input.manualSubagents.map((agent) => ({
    id: agent.id,
    name: agent.name,
    scope: agent.scope,
    route: `/delegate ${agent.id} <task>`,
    backgroundRoute: `/background ${agent.id} <task>`
  }));
  const background = backgroundTaskCounts(input.backgroundTasks);
  if (input.json) {
    return `${JSON.stringify({
      agents: {
        model: input.model,
        autonomousSocietyTool: input.delegateToolEnabled,
        roster: agents,
        background,
        ...(input.workflow !== undefined ? { workflow: input.workflow } : {}),
        ...(input.fileInventory !== undefined ? { fileInventory: input.fileInventory } : {}),
        ...(input.commandReference !== undefined ? { commandReference: input.commandReference } : {})
      }
    })}\n`;
  }
  const roster = agents
    .map((agent) => `    ${agent.id.padEnd(10)} ${agent.scope.padEnd(9)} ${agent.name} · ${agent.route}`)
    .join("\n");
  return [
    "",
    "  agents:",
    `    main            ${input.mainAgentId} · model ${input.model}`,
    `    autonomous      ${input.delegateToolEnabled ? "delegate_to_society enabled" : "disabled"}`,
    ...(input.workflow !== undefined ? [`    workflow        ${formatWorkflowCockpitSummary(input.workflow)}`] : []),
    "    manual lanes:",
    roster,
    `    background      /background [agent] <task> · /cancel-task <id> · ${background.running} running, ${background.cancelled} cancelled, ${input.backgroundTasks.length} total`,
    ...(input.fileInventory !== undefined
      ? [`    file inventory  ${input.fileInventory.counts.accepted} spec(s), ${input.fileInventory.counts.markdownOnly} markdown-only, launchable=${input.fileInventory.rows.filter((row) => row.launchable).length}`]
      : []),
    ...(input.commandReference !== undefined ? [`    safe next       ${input.commandReference.safeNextCommands.join(" | ")}`] : []),
    ""
  ].join("\n");
}

export interface ChatDoctorStatusInput {
  readonly json: boolean;
  readonly backend: string;
  readonly model: string;
  readonly providerId: string;
  readonly workspaceRoot: string;
  readonly projectId: string;
  readonly config: ChatConfig;
  readonly mcpNotes: readonly string[];
  readonly toolCount: number;
  readonly memoryStore: string;
  readonly sessionStore: string;
  readonly backgroundTasks: readonly ChatStatusBackgroundTask[];
  readonly preactionDeny: boolean;
  readonly shellReadinessFailure?: ChatShellReadinessFailure;
  readonly health?: ChatHealthSnapshot;
}

export function formatDoctorStatus(input: ChatDoctorStatusInput): string {
  const mcpWarnings = input.mcpNotes.filter((note) => note.includes("⚠"));
  const checks = [
    { name: "provider", ok: true, detail: `${input.backend} / ${input.providerId} / ${input.model}` },
    { name: "workspace", ok: true, detail: `${input.projectId} @ ${input.workspaceRoot}` },
    { name: "config", ok: true, detail: `${input.config.mcpServers?.length ?? 0} MCP server(s) configured` },
    { name: "mcp", ok: mcpWarnings.length === 0, detail: mcpWarnings.length === 0 ? "healthy or not configured" : `${mcpWarnings.length} warning(s)` },
    { name: "tools", ok: input.toolCount > 0, detail: `${input.toolCount} governed tool(s)` },
    { name: "memory", ok: true, detail: input.memoryStore },
    { name: "sessions", ok: true, detail: input.sessionStore },
    { name: "permissions", ok: true, detail: input.preactionDeny ? "sandbox + approval + preaction-deny" : "sandbox + approval gate" },
    ...(input.shellReadinessFailure !== undefined
      ? [{
          name: "shell",
          ok: false,
          detail: `degraded: ${input.shellReadinessFailure.reason} — ${input.shellReadinessFailure.hint}`
        }]
      : []),
    { name: "background", ok: true, detail: `${input.backgroundTasks.length} task(s) tracked` }
  ];
  const ok = checks.every((check) => check.ok) && input.health?.status !== "blocked";
  if (input.json) {
    return `${JSON.stringify({
      doctor: {
        ok,
        checks,
        ...(input.health !== undefined ? {
          health: input.health,
          sharedHealth: buildChatSharedHealthRef(input.health)
        } : {})
      }
    })}\n`;
  }
  return [
    "",
    `  doctor: ${ok ? "ok" : "needs attention"}`,
    ...(input.health !== undefined ? [`    health      ${input.health.status} · ${input.health.healthId}`] : []),
    ...checks.map((check) => `    ${check.ok ? "✓" : "⚠"} ${check.name.padEnd(11)} ${check.detail}`),
    ...(mcpWarnings.length > 0 ? ["    MCP warnings:", ...mcpWarnings.map((note) => `      ${note.trim()}`)] : []),
    ""
  ].join("\n");
}

export interface ChatDebugStatusInput {
  readonly json: boolean;
  readonly sessionId: string;
  readonly projectId: string;
  readonly model: string;
  readonly providerId: string;
  readonly turn: number;
  readonly historyMessages: number;
  readonly tools: readonly ToolDefinition[];
  readonly mcpToolNames: ReadonlySet<string>;
  readonly lastRunId: string | undefined;
  readonly lastTraceEvents: number;
  readonly lastCognitionClass: CognitionClassification | undefined;
  readonly backgroundTasks: readonly ChatStatusBackgroundTask[];
  readonly sentinel: SentinelStatus;
  readonly operator: ChatOperatorSnapshot;
  readonly health?: ChatHealthSnapshot;
  /**
   * Already-redacted controller failures from THIS session, oldest first. A surface that keeps no
   * failure record omits the field entirely, so `/debug` never implies "no failures" when it simply
   * was not told.
   */
  readonly recentFailures?: readonly ChatDebugFailure[];
}

/** One redacted failure `/debug` replays: when it happened, which stage, and the cause. */
export interface ChatDebugFailure {
  readonly atMs: number;
  readonly stage: string;
  readonly detail: string;
}

export function formatDebugStatus(input: ChatDebugStatusInput): string {
  const snapshot = {
    sessionId: input.sessionId,
    projectId: input.projectId,
    model: input.model,
    provider: input.providerId,
    turns: input.turn,
    historyMessages: input.historyMessages,
    tools: {
      total: input.tools.length,
      readOnly: input.tools.filter((tool) => tool.annotations?.readOnly === true).length,
      mcp: input.mcpToolNames.size
    },
    lastRunId: input.lastRunId,
    lastTraceEvents: input.lastTraceEvents,
    cognition: input.lastCognitionClass,
    sentinel: {
      level: input.sentinel.level,
      repeatStreak: input.sentinel.repeatStreak,
      stallStreak: input.sentinel.stallStreak
    },
    operator: input.operator,
    backgroundTasks: input.backgroundTasks.map(taskSnapshot),
    ...(input.recentFailures !== undefined ? { recentFailures: input.recentFailures } : {}),
    ...(input.health !== undefined ? {
      health: input.health,
      sharedHealth: buildChatSharedHealthRef(input.health)
    } : {})
  };
  if (input.json) {
    return `${JSON.stringify({ debug: snapshot })}\n`;
  }
  return [
    "",
    "  debug:",
    `    session/project  : ${input.sessionId} / ${input.projectId}`,
    `    model/provider   : ${input.model} / ${input.providerId}`,
    `    turns/history    : ${input.turn} / ${input.historyMessages}`,
    `    tools            : ${input.tools.length} total · ${input.mcpToolNames.size} MCP`,
    `    last run/trace   : ${input.lastRunId ?? "none"} / ${input.lastTraceEvents} event(s)`,
    `    cognition        : ${input.lastCognitionClass !== undefined ? `${input.lastCognitionClass.routing.path}/${input.lastCognitionClass.routing.reason}` : "none"}`,
    `    sentinel         : ${input.sentinel.level} · repeat=${input.sentinel.repeatStreak} · stall=${input.sentinel.stallStreak}`,
    `    operator         : ${formatOperatorOneLine(input.operator)}`,
    `    background       : ${input.backgroundTasks.length} task(s)`,
    ...(input.health !== undefined ? [`    health           : ${input.health.status} · ${input.health.healthId}`] : []),
    ...formatDebugRecentFailures(input.recentFailures),
    ""
  ].join("\n");
}

/** The redacted per-session failure log, newest first — the operator-readable half of `/debug`. */
function formatDebugRecentFailures(failures: readonly ChatDebugFailure[] | undefined): readonly string[] {
  if (failures === undefined) return [];
  if (failures.length === 0) return ["    failures         : none this session"];
  return [
    `    failures         : ${failures.length} this session (newest first, redacted)`,
    ...[...failures].reverse().map((failure) =>
      `      ${new Date(failure.atMs).toISOString()} ${failure.stage} — ${failure.detail}`)
  ];
}

export interface ChatSkillsStatusInput {
  readonly json: boolean;
  readonly learningEnabled: boolean;
  readonly rsiEnabled: boolean;
  readonly forgeEnabled: boolean;
  readonly flagshipOrgans: boolean;
  readonly subagents: readonly ChatSubAgentStatusDescriptor[];
  readonly toolSearchEnabled: boolean;
  readonly whyAvailable: boolean;
  readonly inventory?: ChatSkillFileInventory;
  readonly color?: boolean;
  readonly width?: number;
}

/** Artifacts are verified, blocked or invalid; a SKILL.md row is a skill file (guidance only), counted on its own. */
function inventoryCountLine(inventory: ChatSkillFileInventory): string {
  const skillFiles = inventory.rows.filter((row) => row.source === "skill-md").length;
  const blocked = inventory.rows.filter((row) => row.source !== "skill-md" && !row.verification.ok).length;
  const counts = `${inventory.counts.accepted} verified, ${skillFiles > 0 ? blocked : inventory.counts.blocked} blocked, ${inventory.counts.invalid} invalid`;
  return skillFiles > 0 ? `${counts}, ${skillFiles} skill file(s)` : counts;
}

export function formatSkillsStatus(input: ChatSkillsStatusInput): string {
  const posture = commandOnlyCapabilityPosture("builtin-chat");
  const rows = skillPostureRows(input);
  const surfaces = {
    protocol: "omega-chat-skills/v0",
    learnedConventions: input.learningEnabled,
    causalAttribution: input.whyAvailable,
    toolSearch: input.toolSearchEnabled,
    subagents: input.subagents.map((agent) => ({ id: agent.id, scope: agent.scope })),
    recursiveSelfImprovement: input.rsiEnabled,
    runtimeToolForge: input.forgeEnabled,
    flagshipOrgans: input.flagshipOrgans,
    ...(input.inventory !== undefined ? { inventory: input.inventory } : {}),
    posture,
    surfaces: rows,
    safety: {
      noServerStart: true,
      noSecretReads: true,
      noLiveNetwork: true,
      modelTurn: false
    },
    next: ["/learned --json", "/tools --json", "/agents --json", "/autonomy --json"]
  };
  if (input.json) {
    return `${JSON.stringify({ skills: surfaces })}\n`;
  }
  const s = chatStyle(input.color === true);
  const width = Math.min(input.width ?? 60, 60);
  const kw = 19;
  return [
    "",
    `  ${sectionRule(`skills · capability growth · ${rows.length} surface(s)`, width, s)}`,
    styledKv(s, "receipt", s.muted(surfaces.protocol), kw),
    styledKv(s, "posture", formatPostureOneLine(posture), kw),
    styledKv(s, "convention capture", `${onOff(s, input.learningEnabled)} ${s.muted("(/learned, /correct, /rollback)")}`, kw),
    styledKv(s, "causal attribution", `${input.whyAvailable ? s.success("ready for last turn") : s.muted("no completed turn yet")} ${s.muted("(/why)")}`, kw),
    styledKv(s, "tool discovery", `${input.toolSearchEnabled ? s.success("tool_search enabled") : s.muted("disabled")} ${s.muted("(/tools)")}`, kw),
    styledKv(s, "subagents", s.muted(input.subagents.map((agent) => `${agent.id}:${agent.scope}`).join(", ")), kw),
    styledKv(s, "rsi / forge", `${onOff(s, input.rsiEnabled)} / ${onOff(s, input.forgeEnabled)}`, kw),
    styledKv(s, "flagship organs", onOff(s, input.flagshipOrgans), kw),
    ...(input.inventory !== undefined ? [styledKv(s, "file inventory", s.muted(inventoryCountLine(input.inventory)), kw)] : []),
    ...(input.inventory !== undefined
      ? input.inventory.rows.map((row) =>
          `    ${row.path}  ${s.muted(row.source === "skill-md"
            ? "skill file (guidance only; load state in the Skill files list)"
            : row.verification.ok ? "verified" : `blocked: ${row.verification.blockedReason ?? "not verified"}`)}`)
      : []),
    "",
    ...rows.map((row) => formatPostureRowStyled(row, s)),
    "",
    `  ${s.muted(surfaces.next.join("  ·  "))}`,
    ""
  ].join("\n");
}

export function taskSnapshot(task: ChatStatusBackgroundTask): JsonObject {
  return {
    id: task.id,
    agent: task.target,
    task: task.task,
    status: task.status,
    startedAt: task.startedAt,
    carriedTurns: task.carriedTurns,
    ...(task.completedAt !== undefined ? { completedAt: task.completedAt } : {}),
    ...(task.result !== undefined ? { result: task.result } : {}),
    ...(task.error !== undefined ? { error: task.error } : {}),
    ...(task.executionReceipt !== undefined ? { executionReceipt: task.executionReceipt as unknown as JsonObject } : {}),
    ...(task.origin !== undefined ? { origin: task.origin as unknown as JsonObject } : {}),
    ...(task.artifact !== undefined ? { artifact: task.artifact as unknown as JsonObject } : {}),
    ...(task.transcript !== undefined ? { transcriptMessages: task.transcript.messages.length } : {}),
    ...(task.workflowRun !== undefined ? { workflowRun: workflowRunSnapshot(task.workflowRun) } : {})
  };
}

/** A workflow lane's ref for `/tasks --json`, with at most 50 step rows. */
function workflowRunSnapshot(ref: import("./background-workflow-ref.js").ChatBackgroundWorkflowRunRef): JsonObject {
  const progress = ref.progress;
  return {
    ...ref,
    ...(progress !== undefined ? { progress: { ...progress, steps: progress.steps.slice(0, 50) } } : {})
  } as unknown as JsonObject;
}

function backgroundTaskCounts(tasks: readonly ChatStatusBackgroundTask[]): {
  readonly running: number;
  readonly done: number;
  readonly failed: number;
  readonly stale: number;
  readonly cancelled: number;
  readonly total: number;
} {
  const counts = {
    running: 0,
    done: 0,
    failed: 0,
    stale: 0,
    cancelled: 0,
    total: tasks.length
  };
  for (const task of tasks) {
    counts[task.status] += 1;
  }
  return counts;
}

export function truncateOneLine(text: string, max: number): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, Math.max(0, max - 1))}…` : one;
}

/** Why a session with no priced turn has no USD figure (`chat/turn-cost.ts`), each reason once, or `undefined`. */
function unpricedCostReason(cost: { readonly unpricedReasons?: readonly string[] }): string | undefined {
  return (cost.unpricedReasons?.length ?? 0) > 0 ? cost.unpricedReasons!.join("; ") : undefined;
}

// ---- (S4): /context when omega chat sends the project's blocks each turn ----
import { planChatMemoryBlockSend, type ChatMemoryBlockSendSetting } from "./memory-block-send.js";

function contextMemoryBlockSendViews(blocks: readonly MemoryBlock[], send: ChatMemoryBlockSendSetting): ChatContextMemoryBlockView[] {
  return planChatMemoryBlockSend(blocks, send.capTokens).map((row) => ({
    ...contextMemoryBlockView(row.block),
    inPrompt: send.enabled && row.sent,
    tokens: row.tokens
  }));
}

/** `1 for project dana · sent to the model each turn (goal, 13/48 chars) · cap 1000 tokens per turn, ~9 used`, then one line per block. */
function renderContextMemoryBlockSendLines(blocks: readonly MemoryBlock[], send: ChatMemoryBlockSendSetting, project: string): string[] {
  const rows = planChatMemoryBlockSend(blocks, send.capTokens);
  const size = (block: MemoryBlock, chars: number) => block.limit !== undefined ? `${chars}/${block.limit} chars` : `${chars} chars`;
  if (!send.enabled) {
    return [
      `    memory blocks    : ${blocks.length} for project ${project} · not sent to the model (turned off by ${send.off ?? "--no-memory-blocks"} or "memoryBlocks": false)`,
      ...rows.map((row) => `      ${escapeContextControlChars(`${row.block.scope}/${row.block.label}`)} v${row.block.version} ${size(row.block, row.block.content.length)}  ${escapeContextControlChars(row.block.content)}`)
    ];
  }
  const sent = rows.filter((row) => row.sent);
  const used = sent.reduce((total, row) => total + row.tokens, 0);
  const named = sent.slice(0, 3).map((row) => `${escapeContextControlChars(row.block.label)}, ${size(row.block, row.chars)}`).join("; ") + (sent.length > 3 ? `; +${sent.length - 3} more` : "");
  const which = sent.length === rows.length ? "sent to the model each turn" : `${sent.length} of ${rows.length} sent to the model each turn`;
  return [
    `    memory blocks    : ${blocks.length} for project ${project} · ${which}${sent.length > 0 ? ` (${named})` : ""} · cap ${send.capTokens} tokens per turn, ~${used} used`,
    ...rows.map((row) => {
      const state = row.sent ? "sent to the model each turn" : `not sent: over the ${send.capTokens}-token turn cap`;
      return `      ${escapeContextControlChars(`${row.block.scope}/${row.block.label}`)} v${row.block.version} ${size(row.block, row.chars)} · ~${row.tokens} tokens · ${state}  ${escapeContextControlChars(row.block.content)}`;
    })
  ];
}

/** The `/config` lines for the model registry overlay: the window the status bar measures against, and compaction. */
export function formatModelRegistryConfigLines(view: ChatModelRegistryConfigView): string[] {
  const c = view.compaction;
  const files = view.files.length === 0
    ? "no models.json (omega models add · /model add)"
    : view.files.map((file) => `${file.path}${file.errors > 0 ? ` (${file.errors} error(s), not applied: omega models validate)` : file.untrusted === true ? " (not applied: this folder is not trusted, /trust)" : ""}`).join(" + ");
  return [
    `    context window     : ${formatTokenCount(view.contextWindow)} tokens (${view.contextWindowSource === "overlay" ? "models.json" : "catalog"}) · omega models edit <id> --context <tokens> changes it`,
    `    compaction         : auto-compact at ${c.autoCompactPercent}% (forecast ${c.forecastPercent}%) · ${c.strategy}${c.keepRecentTurns !== undefined ? ` · keep last ${c.keepRecentTurns} turns` : ""} · from ${c.source} · /compact <focus> folds now`,
    `    model registry     : ${view.models} model(s), ${view.providers} provider(s), ${view.hidden} hidden · ${files}`
  ];
}

// Imported last (imports are hoisted) so the line numbers above stay put for the docs that cite them.
import type { ChatModelRegistryConfigView } from "./model-registry-config.js";
import { formatTokenCount } from "../connect/model-registry-overlay.js";
