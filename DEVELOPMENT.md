# Development

We build Hoppy in small pull requests. Each one should be reviewable on its own and leave the main branch green.

## Glossary first

Names come from [docs/glossary.md](docs/glossary.md). If a change needs a term that is not listed, add it to the glossary in the same pull request, then use that name in code. Do not invent a parallel word for the same idea.

## Decisions

Accepted decisions are ADRs in [docs/decisions](docs/decisions). Chat is not the record. If a pull request depends on a new decision, add the ADR in that pull request.

## Backlog and review

Issues are the backlog. The user reviews and merges. Do not merge your own pull request as part of opening it.

## Initial target

The [v1 milestone](docs/milestones.md) is the initial target. Work toward that slice. Leave the v1 out-of-scope list out of scope unless an ADR changes it.

## Checks

```bash
pnpm install
pnpm check
```

`pnpm check` formats nothing; it runs Biome, the TypeScript build, the test typecheck, and Vitest (property tests and the MCP smoke test). `pnpm format` writes Biome fixes.

`pnpm install` sets a pre-commit hook that runs gitleaks. Install gitleaks first or the hook will refuse the commit. CI runs the same secret scan.
