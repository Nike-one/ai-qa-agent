# CLAUDE.md

Rules for Claude Code in this repo. The workflow (Jira statuses, sprints, `develop` and `main`) is in README.md; branch and commit rules are in CONTRIBUTING.md.

## Rules

- **No secrets in commits.** Never commit `.env`, tokens, API keys, passwords or `.claude/settings.local.json`. Secrets go in Codespaces or Actions secrets. Check `git status` before every commit and stage files by name, not with `git add -A`.
- **Noreply email only.** Commits use the GitHub noreply address (`<id>+<user>@users.noreply.github.com`). Check `git config user.email` before committing; never set a personal email.
- **One ticket per commit.** A commit covers one AIQA ticket. Do not mix changes from two tickets.
- **Naming.** Branch `AIQA-<n>-short-name`, commit and PR title `AIQA-<n>: summary`, docs-only changes `docs: summary`. Full rule: [CONTRIBUTING.md](CONTRIBUTING.md#naming).
- **Ask first.** Discuss a change and get approval before any commit, push, PR, branch change or Jira and Confluence update. Reading files, running tests and building the image need no approval.
