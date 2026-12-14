# Contributing

Use `pnpm` (not `npm`).

```sh
pnpm install
pnpm --filter @projectwallace/css-selection-runner exec playwright install chromium  # once
```

## Commands

Every workspace owns its scripts and tooling config, so each one is linted, type-checked and tested on its own. Run a script from inside a workspace folder to run it for that workspace only, or from the root to run it for all workspaces.

```sh
pnpm test        # vitest, with coverage
pnpm check       # types (tsc)
pnpm lint        # oxlint + oxfmt --check
pnpm format      # oxfmt
pnpm knip        # unused code and dependencies
pnpm start       # apps only: run the app
pnpm precommit   # root only: all of the above
```

```sh
cd packages/scraper && pnpm lint            # one workspace
pnpm lint                                   # all workspaces, from the root
pnpm --filter @projectwallace/css-selection-scraper lint   # one workspace, from anywhere
```

## Tests

Add tests for every PR. Code without a test is unprotected: a follow-up PR can remove or change it without anyone noticing.

## Layout

```
packages/   libraries, consumed as TypeScript source (no build step)
apps/       things that run: apps depend on packages via workspace:*
```

Each workspace has its own `package.json`, `tsconfig.json` (extending `tsconfig.base.json`), `.oxlintrc.json`, `.oxfmtrc.json` and `knip.config.ts`, with its own devDependencies. Keep the `playwright` version range identical in every workspace that uses it, so one browser install serves them all.

Source runs as-is with Node's type stripping: use `.ts` extensions in relative imports and no TypeScript-only runtime syntax (`enum`, parameter properties).
