# PorkCode

PorkCode is a fork of [OpenCode](https://github.com/anomalyco/opencode). It only talks with providers you configure yourself or the PorkCode provider (given I provide you an API key). All external/close source providers have been stripped from the codebase. Any OpenAI-compatible or Anthropic-compatible endpoint works: a hosted gateway, a company proxy, or a local server like LM Studio, Ollama, or vLLM. There are no built-in cloud vendors.

## What changed from upstream

- Custom endpoints only. The bundled provider set is `openai-compatible`, `openai-compatible/responses`, `openai-compatible/images`, and `anthropic-compatible`. Hosted vendor packages that don't let you set a base URL were removed.
- No network calls by default. Update checks, the hosted model catalog, and the "What's New" changelog are off, and the bundled catalog ships empty. The app works offline until you add a provider.
- No vendor sign-in. Login lists, integration priorities, and Console/subscription flows from upstream were removed or left unreachable.

The rest is upstream OpenCode: the TUI, web UI, desktop app, agent loop, tools, permissions, plugins, and MCP support.

## Install

**Desktop app (macOS, Apple Silicon).** `install-desktop` downloads the latest `desktop-latest` release, clears the quarantine attribute so Gatekeeper never intercepts it, and installs `PorkCode.app` into `/Applications` (`~/Applications` when that isn't writable). Run it again any time to update:

```bash
curl -fsSL https://raw.githubusercontent.com/imrparker/PorkCode/develop/install-desktop | bash
```

Add `--with-cli` to also install the bundled CLI to `~/.porkcode/bin` and put it on your `PATH`; `--no-launch` skips opening the app. Builds are ad-hoc signed and not notarized, so macOS may ask for microphone or folder access the first time the app uses them, and a new build can ask again.

**CLI.** Build from source — `bun install` from the repository root first — then install the binary for your machine:

```bash
cd packages/cli
bun script/build.ts --single
cd ../..
./install --binary packages/cli/dist/cli-darwin-arm64/bin/porkcode  # Apple Silicon example
```

## Development

Requires [Bun](https://bun.sh) at the version pinned in `packageManager`; older releases lack the `check` command and are rejected by the build scripts. Packaged builds also need Node on `PATH`: JS tools (`vite`, `electron-vite`, `electron-builder`) launch through `.cmd` shims, so an x64-emulated Node on ARM64 Windows fails to find the native bindings that Bun installed for arm64.

```bash
bun install

# TUI from source
bun run dev

# Web app (with the backend running: bun dev serve --port 4096)
bun run dev:web

# Desktop app
bun run dev:desktop

# Lint + typecheck
bun run check
```

Tests live in each package. Run them from that package's directory, for example `cd packages/core && bun run test`. The Playwright e2e suite runs with `bun run test:e2e:built` from `packages/app`.

## Attribution and license

PorkCode is derived from [OpenCode](https://github.com/anomalyco/opencode) by the opencode project, used under the MIT License. The original copyright notice stays in [LICENSE](LICENSE). This repository keeps a fresh history that starts at an import of upstream `dev` at commit [`73c95abac2`](https://github.com/anomalyco/opencode/commit/73c95abac21dfe308f649f10b7c7df549ef94c59). Everything after that import is PorkCode work.

Syncing from upstream works vendor-drop style. The import commit's tree matches `dev@73c95abac2` byte for byte, so a sync means applying `git diff <old-base>..<new-tip>` from an `upstream` remote onto this branch and committing the result. See [CHANGELOG.md](CHANGELOG.md) for what this fork changes and why.

```
MIT License

Copyright (c) 2025 opencode

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
