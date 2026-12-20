/**
 * The claude-code chat backend deliberately disables tools. A model can still emit tool-call
 * markup as text, so explain the limitation in the prompt and remove that markup from replies.
 */

/** Appended to every claude-code chat system prompt. */
export const CLAUDE_CODE_NO_TOOLS_NOTE = [
  "Omega's claude-code chat backend cannot run tools: no tool call will run and no tool result will come back.",
  "Do not write tool-call markup such as <invoke> or <function_calls>.",
  "Answer from the conversation alone. If the task needs files read or commands run, say so in one sentence and suggest",
  'running it as one task with tools: `omega code-worker chat --provider claude-code --task "<the task>"`.',
].join(" ");

function toolCallBlockedNotice(tool: string | undefined, repeated: boolean): string {
  const name = tool === undefined ? "a tool" : `\`${tool}\``;
  return repeated
    ? `\nAlso asked to run ${name}; nothing ran.\n`
    : `\nThe model asked to run ${name}, but the claude-code backend can't run tools, so nothing ran. ` +
      'To run it with tools, use `omega code-worker chat --provider claude-code --task "..."`.\n';
}

const BLOCKS = [
  { open: "<invoke", close: "</invoke>", names: true },
  { open: "<function_results", close: "</function_results>", names: false },
] as const;
const WRAPPERS = ["<function_calls>", "</function_calls>"] as const;
const OPENERS = [...BLOCKS.map((block) => block.open), ...WRAPPERS];
const MAX_BLOCK_CHARS = 200_000;

function toolName(block: string): string | undefined {
  return /^<invoke\s+name\s*=\s*"([^"]{1,80})"/u.exec(block)?.[1];
}

/** Keep a possible opener suffix until the next stream chunk arrives. */
function partialOpenerTail(text: string): number {
  let best = 0;
  for (const opener of OPENERS) {
    for (let length = Math.min(opener.length - 1, text.length); length > best; length -= 1) {
      if (text.endsWith(opener.slice(0, length))) {
        best = length;
        break;
      }
    }
  }
  return best;
}

/** Filters model text while retaining state across stream chunks. */
export class ToolMarkupFilter {
  private pending = "";
  private inside: (typeof BLOCKS)[number] | undefined;
  private blocked = 0;

  get blockedCount(): number {
    return this.blocked;
  }

  push(chunk: string): string {
    this.pending += chunk;
    let output = "";

    for (;;) {
      if (this.inside !== undefined) {
        const end = this.pending.indexOf(this.inside.close);
        if (end < 0) {
          if (this.pending.length > MAX_BLOCK_CHARS) {
            this.pending = this.pending.slice(-this.inside.close.length);
          }
          return output;
        }
        const block = this.pending.slice(0, end);
        this.pending = this.pending.slice(end + this.inside.close.length);
        if (this.inside.names) {
          this.blocked += 1;
          output += toolCallBlockedNotice(toolName(block), this.blocked > 1);
        }
        this.inside = undefined;
        continue;
      }

      let openerIndex = -1;
      let opener = "";
      for (const candidate of OPENERS) {
        const index = this.pending.indexOf(candidate);
        if (index >= 0 && (openerIndex < 0 || index < openerIndex)) {
          openerIndex = index;
          opener = candidate;
        }
      }
      if (openerIndex < 0) {
        const keep = partialOpenerTail(this.pending);
        output += this.pending.slice(0, this.pending.length - keep);
        this.pending = this.pending.slice(this.pending.length - keep);
        return output;
      }

      output += this.pending.slice(0, openerIndex);
      this.pending = this.pending.slice(openerIndex);
      if ((WRAPPERS as readonly string[]).includes(opener)) {
        this.pending = this.pending.slice(opener.length);
        continue;
      }
      this.inside = BLOCKS.find((block) => block.open === opener);
    }
  }

  /** Flush text at the end of a turn, including an unterminated tool call. */
  flush(): string {
    if (this.inside !== undefined) {
      if (this.inside.names) {
        this.blocked += 1;
        const output = toolCallBlockedNotice(toolName(this.pending), this.blocked > 1);
        this.inside = undefined;
        this.pending = "";
        return output;
      }
      this.inside = undefined;
      this.pending = "";
      return "";
    }

    const output = this.pending;
    this.pending = "";
    return output;
  }
}

/** Filter a complete non-streaming fallback response. */
export function stripToolMarkup(text: string): string {
  const filter = new ToolMarkupFilter();
  return filter.push(text) + filter.flush();
}
