# Repository Guidelines

Start with [architecture](docs/architecture.md), [product direction](docs/product-direction.md), and the relevant module READMEs ([tools](tools/README.md), [tests](tests/README.md), and `src/*/README.md`) before making changes.

## Project structure

Keep account, timeline project, and content library data separate. Follow the [product direction](docs/product-direction.md) and check [supported cases](tools/data/README.md#计算支持与验证资料) before extending mechanics. Keep modules cohesive by domain, avoid deep cross-domain coupling, and split files only for real reuse or clear boundaries rather than line or field counts.

- `src/schema` defines shared contracts. `src/game-data` owns canonical JSON and catalog loading. `src/engine` evaluates attributes, damage, and timelines. Both depend only on schema.
- `src/web` owns Vue UI, state, Worker, desktop, and server adapters. Import other workspaces through `@leyline/*`. Keep reactive state out of domain modules.
- Put maintained images and vectors in `assets`, evidence in `tools/data/sources`, and unmanaged upstream material in ignored `.references`. Keep tool entry points in `tools/scripts` and shared helpers in `tools/lib`.

## Local development

Use Node.js 24+ and pnpm 11.3.0 from the repository root. CI uses Node.js 24.

| Command | Purpose |
| --- | --- |
| `pnpm install --frozen-lockfile` | Install locked dependencies. |
| `pnpm dev` | Prepare resources and start the web app. |
| `pnpm data:build` / `pnpm data:check` | Generate resources offline / verify adopted data. |
| `pnpm architecture:check` / `pnpm typecheck` | Check module boundaries and hygiene / TypeScript and Vue types. |
| `pnpm check` | One-command gate (`architecture:check` + `check-docs` + `typecheck`). |
| `pnpm format` / `pnpm format -- --check` | Format `src/`, `tools/`, and `tests/` source files (BOM/LF/whitespace/CSS blocks), or pass `--metadata` to order JSON metadata / check anti-packing & style rules. Optional local hook: `git config core.hooksPath .githooks`. |
| `pnpm build` then `pnpm build:check` | Build and verify the production web bundle. |

## Code and data conventions

Use strict TypeScript, two spaces, single quotes, and semicolons (configured in `.editorconfig` and `.vscode/settings.json`; check with `pnpm format -- --check` and auto-format with `pnpm format`). Use PascalCase for Vue components, camelCase for functions, and kebab-case for other filenames. Preserve deterministic event order, seeded randomness, and per-run state.

Use `CharacterMetadata` for built-in and custom characters. Preserve IDs, units, precision, and meaningful array order. Use shared strict JSON helpers and UTF-8 without BOM, two spaces, LF, and one final newline. Review captured data before adopting it into `src/game-data/data`. Keep operational details in module READMEs per the [documentation standard](docs/documentation.md).

## Testing

During daily iteration, run `pnpm typecheck` and a relevant short Vitest case for the changed area; before merging, run `pnpm check` and `pnpm test`. Run content, build, E2E, or desktop checks when changing data, UI, Worker paths, or preparing a release. Start long suites or full audits only when requested and within the user's time limit, applying the same limit to subagents and background jobs, and record any outstanding acceptance checks.

Full acceptance uses `pnpm test` for Vitest (`tests/engine/**` and `tests/workflows/**`, 0 `skip`, target ≤ 15s) and `pnpm test:content` for Node content checks (`tests/content/*.test.mjs`). Derive mechanics expectations independently from traceable sources; automated tests generate deterministic legal fixtures from `src/game-data/data/` with zero `.references/` dependency. [Evidence standard](docs/evidence-and-validation.md)

Browser and Worker acceptance uses built resources and `pnpm test:e2e` (`tests/e2e/dev/**`, target ≤ 2 min, serial with one worker). For example, the inventory journey is `pnpm exec playwright test tests/e2e/dev/inventory-and-imports.spec.ts --project=chromium --workers=1 --reporter=line`. Production dual-path checks use `pnpm test:e2e:prod` (`tests/e2e/prod/**`). Packaged desktop acceptance uses `node tests/e2e/desktop/workspace.mjs`. Run browser and desktop acceptance serially with one worker. `playwright.config.ts` must declare finite `globalTimeout`, `timeout`, `use.actionTimeout`, and `use.navigationTimeout` (enforced by `pnpm check`), and `tests/e2e/**` bans `test.setTimeout(0)` and `test.slow()`. Every agent, subagent, or background job invoking `playwright test` **must** attach an explicit outer timeout guard/timer (e.g., `NotificationTimeoutSeconds` or `--global-timeout`) and terminate lingering processes promptly if Windows Vite `webServer` teardown hangs after test results finish printing. [Test commands](tests/README.md)

## UI and storage

Review UI changes before implementation. Keep `WorkspaceShell`, candidate editing in `TeamWorkspace`, and the Project calculator’s own loadouts and baseline. For U1 reviews, use frontend-design, web-design-guidelines, and webapp-testing against the [interface standard](docs/interface.md). Preserve [effective-roll bases](src/web/README.md#平均条数与有效条数), [import and inventory semantics](src/web/README.md#外部导入协议), and existing user files and browser storage during cleanup.

## Commits and pull requests

Obtain explicit approval before committing or pushing. Use a descriptive scoped prefix such as `feat(engine):` or `test(calculator):`. Keep dependency changes with their lockfile and patches. Describe behavior and validation in the PR, link relevant issues, and attach screenshots for UI changes. Follow the [delivery workflow](tools/README.md#构建托管与本地交付操作) for packaging and pruning.
