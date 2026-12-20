# Install a plugin
<!-- page: type=how-to status=ready backed-by=examples/docs/how-to/tools/ht1/install-a-plugin.ts applies-to=cli -->

Add a plugin someone else wrote with `omega plugins`: read what it will run, install it switched off, check its files, then turn it on.

## When to use

- **Someone else wrote a plugin** you want in `omega chat` ([steps](#steps)).
- **You must read what it runs** before anything starts ([Read the manifest](#read-the-manifest)).
- **Files must match what you reviewed** ([Check the files are the ones you read](#check-the-files-are-the-ones-you-read)).

## When not to use

- **You wrote the tool yourself.** Define it in code ([Define a validated tool](define-a-validated-tool.md)).
- **A single MCP server is all it is.** Connect it directly ([Connect an MCP server](connect-an-mcp-server.md)).

## Before you start

- A built checkout (`pnpm install && pnpm build`); here `omega` is `node packages/cli/dist/index.js`.
- A plugin directory containing `omega.plugin.json`: `mkdir notes-plugin && cp examples/docs/how-to/tools/ht1/notes-plugin/omega.plugin.json examples/cookbook/16-mcp-notes-agent/notes-server.mjs notes-plugin/`.
- Familiarity with [Plugins and capability packs](../../integrations/plugins-and-packs.md).

## Steps

<!-- steps -->
### Read the manifest

A plugin's only runnable part is an MCP server, which runs as its own process. The manifest says how to start it and which variables it reads:

<!-- include: examples/docs/how-to/tools/ht1/notes-plugin/omega.plugin.json#L1-L28 -->
```json
{
  "manifest": "omega-plugin/v1",
  "id": "acme.notes",
  "name": "Notes",
  "version": "1.0.0",
  "description": "Saves and lists short notes.",
  "publisher": "Acme",
  "engines": { "omega": ">=0.0.1" },
  "config": [
    {
      "name": "NOTES_FILE",
      "description": "The JSON file the notes are kept in.",
      "required": true,
      "secret": false
    }
  ],
  "contributes": {
    "mcpServers": [
      {
        "name": "notes",
        "command": "node",
        "args": ["${pluginRoot}/notes-server.mjs"],
        "env": { "NOTES_FILE": "${config:NOTES_FILE}" },
        "tools": ["add_note", "list_notes"]
      }
    ]
  }
}
```

`${pluginRoot}` is the plugin's directory, and `${config:NOTES_FILE}` the variable's value when the server starts. `tools` lists the server's tools that `omega chat` offers, and leaves the rest out. Read the program it runs, `notes-server.mjs`, first.

### Install it switched off

<!-- verified-by: examples/docs/how-to/tools/ht1/install-a-plugin.test.ts -->
```bash
omega plugins add ./notes-plugin --disabled
```

`add` prints what the plugin will run and the variables it reads, then asks. Off a terminal it installs nothing unless you add `--yes`. `--disabled` records the plugin without letting it start. The install records a sha256 fingerprint of the plugin's files, `dist/` and `build/` included, and of every installed package under `node_modules` (see Limits).

### Check the files are the ones you read

<!-- verified-by: examples/docs/how-to/tools/ht1/install-a-plugin.test.ts -->
```bash
omega plugins verify acme.notes
```

`verify` hashes the files again and compares them with the fingerprint. It prints `ok` and exits 0, or `drifted` and exits 1.

### Turn it on

<!-- verified-by: examples/docs/how-to/tools/ht1/install-a-plugin.test.ts -->
```bash
omega plugins enable acme.notes
NOTES_FILE=$PWD/notes.json omega plugins list
```

Enabled, the plugin is `available` once its variables are set, `needs-config` before then. `NOTES_FILE=$PWD/notes.json omega plugins inspect acme.notes` shows the command that would start.
<!-- /steps -->

<details><summary>Source</summary>

`add`, `verify`, `enable` and `list` (`packages/cli/src/plugin-command.ts:142-337`, `packages/cli/src/plugin-command.ts:436-571`); `tools` becomes the server's tool allowlist in `omega chat` (`packages/core/src/plugin-registry.ts:261`, `packages/cli/src/chat/mcp-tool-selection.ts:88-101`); the confirmation off a terminal (`packages/cli/src/plugin-command.ts:339-347`); the order of the availability checks, disabled first (`packages/core/src/plugin-registry.ts:97-118`); the fingerprint check (`packages/cli/src/plugin-store.ts:448-462`).

</details>

## Check that it works

The check runs these commands in a temporary directory with its own `HOME` and `OMEGA_HOME`. The directory prints as `<dir>`:

<!-- verified-by: examples/docs/how-to/tools/ht1/install-a-plugin.test.ts -->
```bash
node --import tsx --import ./examples/docs/_shared/preload.ts examples/docs/how-to/tools/ht1/install-a-plugin.ts
```

<!-- output-of: node --import tsx --import ./examples/docs/_shared/preload.ts examples/docs/how-to/tools/ht1/install-a-plugin.ts timeout=60 -->
```text
$ omega plugins add ./notes-plugin --disabled   # off a terminal
…
Refusing to install without confirmation off a TTY. Re-run with --yes once you have read the summary above.
Nothing was installed.
(exit 1)
$ omega plugins add ./notes-plugin --disabled --yes

Notes (acme.notes@1.0.0)
  Saves and lists short notes.
  publisher: Acme
  root: <dir>/notes-plugin
  integrity: sha256:<fingerprint> over 2 file(s)
  requires omega >=0.0.1 (running 1.8.0)

  Will run OUT OF PROCESS, behind Omega's MCP supervisor and approval gates:
    acme.notes.notes:  node ${pluginRoot}/notes-server.mjs
      tools bridge as acme.notes.notes_<tool>

  Reads configuration from the environment (values are never stored here):
    NOTES_FILE (required) — The JSON file the notes are kept in.

Installed acme.notes@1.0.0 → <dir>/home/.omega/plugins.json
Status: disabled (omega plugins enable <id>)
(exit 0)
$ omega plugins verify acme.notes
  ok       acme.notes  sha256:<fingerprint>
(exit 0)
$ omega plugins enable acme.notes
Enabled acme.notes.
(exit 0)
$ omega plugins list
Installed plugins (1) — <dir>/home/.omega/plugins.json

  acme.notes@1.0.0  needs-config (set the environment variable NOTES_FILE in the shell that starts omega, e.g. NOTES_FILE=<value> omega chat)
    Notes — <dir>/notes-plugin
    servers: acme.notes.notes
(exit 0)
$ NOTES_FILE=$PWD/notes.json omega plugins list
Installed plugins (1) — <dir>/home/.omega/plugins.json

  acme.notes@1.0.0  available
    Notes — <dir>/notes-plugin
    servers: acme.notes.notes
(exit 0)
```

The registry, `plugins.json` in Omega home, is owner-readable only. After editing `notes-server.mjs`, the test checks that `verify` exits 1, marks the plugin `drifted` and prevents startup; `add` re-records it. For fresh installs, editing `dist/` fails `verify`, and so does editing any installed dependency.

## Variations

<!-- tabs -->
<!-- tab: Use it from your own code -->
`omega chat` starts every available plugin's servers by itself. An agent you run from code does not: read the registry, resolve the servers that may start, and connect to each. See [Use a plugin's tools in your own agent](../../integrations/plugins-and-packs.md#use-a-plugins-tools-in-your-own-agent).
<!-- tab: Switch it off or remove it -->
`omega plugins disable acme.notes` leaves it installed but prevents it from starting; `remove` takes it out of the registry.
<!-- /tabs -->

<details><summary>Source</summary>

`disable` and `remove` (`packages/cli/src/plugin-command.ts:543-601`); the registry path and its file mode (`packages/cli/src/plugin-store.ts:93-96`, `packages/cli/src/plugin-store.ts:530-544`).

</details>

## Limits

> [!WARNING]
> **Limits.**
> - Direct plugin installation accepts a local directory only, not a registry or URL. Approved Hub entries can be installed with `omega hub add <name> --install` and remain switched off for review.
> - The fingerprint shows that files changed after you approved them. It says nothing about files you approved without reading.
> - `.omega`, `.git`, `.hg` and `.svn` are left out. In `node_modules`, links are recorded by their target and not followed. Over 2,000 packages, 20,000 files, 256 MiB or 12 levels is refused.
> - A record made before dependencies were covered is checked without them unless you run `omega plugins verify --repin`, which trusts what `node_modules` holds then.
> - A plugin's server runs with your user's permissions. It sees the minimal environment that every local MCP server gets, plus the variables its manifest grants.

<details><summary>Source</summary>

`add` resolves its argument as a directory on disk (`packages/cli/src/plugin-command.ts:193-199`). The directories the fingerprint skips, and its size caps (`packages/cli/src/plugin-store.ts:38-48`, `packages/cli/src/plugin-store.ts:112-155`), and the dependency walk with its caps (`packages/cli/src/plugin-store.ts:179-293`); fingerprint verification and `--repin` (`packages/cli/src/plugin-store.ts:363-429`, `packages/cli/src/plugin-command.ts:447-504`). A plugin's server environment is built from its manifest's `env` (`packages/core/src/plugin-registry.ts:228-230`), and `omega chat` starts a stdio server with only a minimal environment plus that (`packages/cli/src/chat/mcp-bridge.ts:581-590`, `packages/core/src/mcp.ts:1031-1056`). `omega chat` resolves plugins with the fingerprint check at startup (`packages/cli/src/chat/plugin-mcp-servers.ts:50-60`).

</details>

## If something goes wrong

- **`drifted — NOT started: the files changed since you approved them`.** Read what changed in the plugin's directory, then run `omega plugins add <dir>` again to re-record it, or `omega plugins remove <id>`.
- **`needs-config (set the environment variable NOTES_FILE in the shell that starts omega, e.g. NOTES_FILE=<value> omega chat)`.**
- **`Nothing was installed — omega.plugin.json is not valid:`** Each line after it names the problem: a manifest rule it breaks, a command file missing from the plugin, or a directory over 512 files or 16 MiB. The rules are in [The plugin manifest](../../integrations/plugins-and-packs.md#the-plugin-manifest-omegapluginjson).
- **`Did you mean: omega plugins add <dir>/plugin`.** A Hub plugin's manifest sits one level down: run the suggested command, or `omega hub add <name> --install`.
- **`No plugin named '<id>' is installed.`** Use the `id` from the manifest, as `omega plugins list` prints it.

<details><summary>Source</summary>

The availability lines (`packages/core/src/plugin-registry.ts:129-136`); the refusal to install and its reasons (`packages/cli/src/plugin-command.ts:237-238`, `packages/cli/src/plugin-store.ts:143-149`, `packages/cli/src/plugin-store.ts:391-407`); an unknown id (`packages/cli/src/plugin-command.ts:566`).

</details>

## Related

<!-- cards -->
- [Plugins and capability packs](../../integrations/plugins-and-packs.md): the manifest, every option, and capability packs.
- [Connect an MCP server](connect-an-mcp-server.md): mount a server from code, with your own allowlist.
- [omega plugins](../../reference/cli/plugins.md): every subcommand and flag.
<!-- /cards -->
