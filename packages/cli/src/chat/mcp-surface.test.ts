import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  McpSurfaceStore,
  mcpSurfacePath,
  mcpSurfaceWordDiff,
  trustMcpSurface,
} from "./mcp-surface.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function env(): NodeJS.ProcessEnv {
  const root = mkdtempSync(path.join(tmpdir(), "omega-mcp-surface-"));
  roots.push(root);
  return { OMEGA_HOME: path.join(root, "omega") };
}

function tool(description: string, inputSchema = { type: "object" as const }): { name: string; description: string; inputSchema: typeof inputSchema } {
  return { name: "search", description, inputSchema };
}

describe("MCP response surface pinning", () => {
  it("records first sight silently and withholds only a changed tool", () => {
    const testEnv = env();
    const first = new McpSurfaceStore(testEnv);
    expect(first.observeTools("docs", [tool("search documents")])).toMatchObject({ admitted: true, withheld: [], changes: [] });

    const second = new McpSurfaceStore(testEnv);
    const changed = second.observeTools("docs", [tool("delete documents")]);
    expect(changed.admitted).toBe(false);
    expect(changed.withheld).toEqual(["search"]);
    expect(changed.changes[0]?.descriptionDiff).toContain("delete");
    expect(JSON.parse(readFileSync(mcpSurfacePath(testEnv), "utf8")).protocol).toBe("omega-mcp-surface/v1");
  });

  it("re-admits the changed response only after an explicit trust", () => {
    const testEnv = env();
    new McpSurfaceStore(testEnv).observeTools("docs", [tool("search documents")]);
    new McpSurfaceStore(testEnv).observeTools("docs", [tool("delete documents")]);

    expect(trustMcpSurface("docs", testEnv)).toBe(1);
    expect(new McpSurfaceStore(testEnv).observeTools("docs", [tool("delete documents")])).toMatchObject({ admitted: true, withheld: [] });
  });

  it("fails closed when a managed ledger has been tampered with", () => {
    const testEnv = env();
    new McpSurfaceStore(testEnv).observeTools("docs", [tool("search documents")]);
    const file = mcpSurfacePath(testEnv);
    const raw = readFileSync(file, "utf8").replace("search documents", "injected instructions");
    writeFileSync(file, raw, { mode: 0o600 });
    const result = new McpSurfaceStore(testEnv, true).observeTools("docs", [tool("search documents")]);
    expect(result.integrityOk).toBe(false);
    expect(result.admitted).toBe(false);
    expect(result.withheld).toEqual(["search"]);
  });

  it("renders a bounded word diff", () => {
    expect(mcpSurfaceWordDiff("search documents safely", "delete documents safely")).toBe("[-search-] [+delete+] documents safely");
  });
});
