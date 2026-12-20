# Lightspeed measurements

Internal measurement scripts that count what Omega does at start-up and on its hot paths, so a change can be compared with its merge base. Every result is a deterministic fixture: no secret is used and no request leaves the process for a model provider.

No speed claim is made from these scripts or from their CI job. Their numbers are for comparing two commits on the same runner, not for publishing.

## The scripts

| File | What it measures |
| --- | --- |
| `startup-syscalls.mjs` | What `omega --version` and `omega --help` do at start-up: the file and process system calls counted with `strace -c` (Linux only), with wall time as info. |
| `fanout-cpu.mjs` | One input, N parallel agent nodes and one output on a zero-latency stub model, one fresh child process per size: model calls, checkpoints, steps and trace events, with CPU time, peak RSS and wall time as info. |
| `chat-frames.mjs` | A minimal Ink surface receives exactly 2,000 one-character answer deltas through a fake TTY: deterministic stdout bytes and write calls, plus React commits per flush. |
| `prompt-prefix.mjs` | How much of each request body stays byte-identical across a scripted multi-turn conversation, with memory off and on. The real Anthropic Messages and OpenAI Responses adapters build the requests and a recording fetch answers them in the process. |
| `run-all.mjs` | Runs the three scripts above, each in its own child process with `--json`, and writes one document. |
| `compare.mjs` | Compares two `run-all.mjs` documents and prints a markdown report. |

The `*-lib.mjs` files hold the pure helpers of each script; they and every `*.test.mjs` import no workspace package. Each measurement script's header comment says exactly what it counts and how. Every measurement script exports `measure(options)` and, run directly, prints a short table, or with `--json` exactly one JSON object:

```json
{ "name": "...", "counters": { "...": 0 }, "info": { "...": 0 }, "notes": ["..."] }
```

## Counters and info values

- `counters` are meant to be deterministic: counts, byte sizes and 0/1 flags that should come out the same on every run of the same commit. That is not confirmed yet (trace event counts can depend on timing, and `strace -f` counts include Node's own threads): the first CI runs must show two runs of one commit agree before a later comparison gates on any counter. `compare.mjs` marks each counter that differs between the two commits.
- `info` values are noisy: wall time, resident memory, CPU time. They are reported in a separate "Informational (noisy)" table and are never gated.

`run-all.mjs` writes `{ commit, node, platform, results, failures }`. A script that exits non-zero, times out or prints anything but one valid measurement is listed under `failures` with its exit code and the tail of its stderr; the other scripts still run.

## Run locally

From the repository root, after an install and a build:

```sh
pnpm install --frozen-lockfile
pnpm -r --sort build
node --test bench/lightspeed/*.test.mjs
node bench/lightspeed/run-all.mjs --out .omega/bench/lightspeed/head.json
```

Run one script on its own with `node bench/lightspeed/fanout-cpu.mjs` (a table) or `--json`; `fanout-cpu.mjs` also takes `--sizes 100,512,1000`. `chat-frames.mjs` uses the installed CLI Ink and React packages and takes `--deltas 2000`. `startup-syscalls.mjs` needs Linux with `strace` installed for its syscall counters; elsewhere it reports `strace_available: 0` and a note.

To compare two commits, run `run-all.mjs` in a checkout of each (copy this directory into the older one if it does not have it), then:

```sh
node bench/lightspeed/compare.mjs --base base.json --head head.json --out compare.md
```

`compare.mjs` exits 0 whatever the values are, and 2 only when an input cannot be read. When the merge base has a note HEAD does not, the report lists it after HEAD's notes with a `base:` prefix. `run-all.mjs --verify head.json` exits 1 when the document lists a failure, or when a result shows a script ran without measuring: a counter ending in `Measured` that is 0, or a `startup-syscalls` result whose `<cmd>.exit_status` is not 0 or that, on Linux, has `strace_available` 0 or lacks a `version.*` or `help.*` file or process syscall counter.

The tests (`*.test.mjs`) need no install and no build.

## In CI

`.github/workflows/lightspeed-perf.yml` runs on a pull request that changes `bench/lightspeed/`, `bench/fan-out-overhead/` (which `fanout-cpu.mjs` imports), `packages/core/`, `packages/cli/`, `packages/memory/`, `pnpm-lock.yaml` or the workflow itself, and on a manual dispatch. It is not a required check. On `ubuntu-24.04` it:

1. installs `strace` and runs the tests in this directory;
2. installs and builds the workspace and runs `run-all.mjs` into `head.json`;
3. adds a git worktree of the merge base, copies this directory from HEAD into it, installs and builds it, and runs `run-all.mjs` there into `base.json`. A pull request uses the merge base with its base branch. A manual run uses the `base` input when given, else the merge base with `main`; when that is HEAD itself (a run on `main`), it uses `HEAD^`;
4. writes the `compare.mjs` report into the job summary;
5. fails if a script failed on HEAD or its result shows it measured nothing (`run-all.mjs --verify`; a failure on the merge base only is listed in the report);
6. uploads `head.json`, `base.json` and `compare.md` as the `lightspeed-perf` artifact.

A changed counter or info value never fails the job.
