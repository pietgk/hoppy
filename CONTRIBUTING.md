# Contributing

Hoppy is public. Read [SECURITY.md](SECURITY.md) before you add a file.

Do not commit tokens, `.env` files, database files, credentials, personal data, mail, or real job content. Tests and fixtures use synthetic placeholders only.

```bash
pnpm install
pnpm check
```

Install [gitleaks](https://github.com/gitleaks/gitleaks#installing) so the pre-commit hook can scan staged changes. CI runs the same scan.

How we work is in [DEVELOPMENT.md](DEVELOPMENT.md): small pull requests, glossary updates in the same pull request as a new term, decisions recorded as ADRs, issues as the backlog. The user reviews and merges.

The initial target is the [v1 milestone](docs/milestones.md).
