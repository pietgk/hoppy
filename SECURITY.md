# Security

This repository is public. Treat every file, commit, and pull request description as public.

## Never commit

- Tokens, passwords, API keys, OAuth client secrets, refresh tokens, or session cookies
- `.env` files, credential files, or key material (`.pem`, `.key`, and similar)
- SQLite databases (`*.db`) or dumps that could hold mail or job content
- Personal names, email addresses, company names, or real job data, including in tests and fixtures
- Private mail, screenshots of a real inbox, or exports from a real account

`.env.example` lists variable names and empty placeholders only. `.gitignore` ignores databases, env files, and common credential filenames. gitleaks runs in the pre-commit hook and in CI. A hook can be skipped, so CI is the backstop. Do not disable either to land a change.

Use synthetic placeholder data in tests and docs. The Gmail intake source is tested with a scripted HttpClient and placeholder messages, such as a subject "Application received — Example Co". It does not need a live mailbox in CI.

## Reporting

If you find a secret in the history or a vulnerability, open a private GitHub security advisory on this repository. Do not open a public issue that contains a live secret, and do not paste the secret into the advisory. Say where it is and rotate it.
