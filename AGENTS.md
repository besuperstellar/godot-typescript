# AGENTS.md

A GDExtension for Godot 4.7.2 that makes TypeScript a Godot script language: V8 runs scripts on macOS arm64, Linux x86_64 and Android arm64, and the browser's own engine runs them on the web. It knows no game: it is built, tested and released from this repository, and a game installs a release's files into its `addons/typescript/`.

## Commands

| Command | When |
| --- | --- |
| `make help` | lists every target; `PLATFORMS` (macos, linux, android, web) means the same in each |
| `make` | builds this computer's library into `build/addon/` |
| `make test` | a change ends with this passing |
| `make test-debugger` | and this |
| `make test-export PLATFORMS="<this computer's> web android"` | when a change reaches exports |

Device runs (`make test-device`) need a device. [docs/contributing.md](docs/contributing.md) has what each target checks.

## Rules

- **Run one Godot at a time,** headless where a window isn't needed, and stop every process you start.
- **Never edit the generated files** in `build/intermediate/generated/`: change the generator (`generator/`). Read the diff of `generator/extension_api.exceptions.txt` after any generator change.
- **Godot comes from `GODOT` or `pinned-files.json`, checked by version** (`make -s godot-path`).
- **Android comes from `ANDROID_HOME`, `ANDROID_NDK_ROOT` and `JAVA_HOME` only.** Nothing here searches for an SDK, a JDK or a Godot.
- **A comment says what the code can't:** a constraint, or a reason a reader would otherwise undo. Docs and messages name this repository's paths and targets, never a particular game's.
- **A code comment that cites a docs page** names the page and a section heading on it. Renaming a section means updating those comments: `grep -rn "docs/" --exclude-dir=build --exclude-dir=node_modules .`
- **Tools are TypeScript on Node 24, on `@besuperstellar/stellar-build`, with Vitest tests beside them.** Don't add Python; only godot-cpp's binding generator and a few existing test and release scripts still use Python 3.
- **TypeScript asserts no type and names no function after a preposition.** Parse a value, narrow it with a check, or build the full value instead of `as`. A name reads without its arguments: `readApk`, not `contentsOf`. The Grit rules in `tools/biome/` enforce both, in the tools Biome checks.
- **What a game relies on** (the checks' command lines, `node addons/typescript/checks/godot-export.mjs <godot export command…>` and `node addons/typescript/checks/apk-typescript.mjs <apk>`, and their exit codes, `make install`'s variables and output, the release zip's name and its `addons/typescript/` root, `SHA256SUMS`'s format) breaks every game when it changes: say so in the release's notes.

## Describing a change

Describe each commit with an active verb phrase of 50 characters or fewer, then one short paragraph saying what it does and why ([docs/contributing.md](docs/contributing.md#describing-a-change)).

## Which page to read

| Changing | Read |
| --- | --- |
| the runtime, the generator, the layer | [docs/design.md](docs/design.md), the section for that part, and [docs/glossary.md](docs/glossary.md) for its words |
| the build, the tests, a pin, a platform, releases | [docs/contributing.md](docs/contributing.md) |
| what a script writes, or the `godot` module's API | [docs/scripting.md](docs/scripting.md) |
| the addon's files, the export checks, exports | [docs/game-setup.md](docs/game-setup.md) |
| a hot path, or anything measured | [docs/performance.md](docs/performance.md) |
