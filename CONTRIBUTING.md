# Contributing

Every piece of work has a Jira ticket in the AIQA project. Put the ticket key in the branch, the commit and the PR title, so the GitHub for Jira app links them to the ticket.

## Branches

- `main` is production. It only changes at the sprint-end release.
- `develop` collects approved work during the sprint.
- Cut every feature branch from `develop` and open its PR against `develop`.
- At the end of each sprint, one release PR from `develop` to `main` is merged.

```bash
git checkout develop && git pull
git checkout -b AIQA-<n>-short-name
```

## Naming

| What      | Format                  | Example                                   |
|-----------|-------------------------|-------------------------------------------|
| Branch    | `AIQA-<n>-short-name`   | `AIQA-17-naming-convention`               |
| Commit    | `AIQA-<n>: summary`     | `AIQA-17: add branch and commit naming rule` |
| PR title  | `AIQA-<n>: summary`     | `AIQA-17: add branch and commit naming rule` |

- One ticket per commit.
- Docs-only changes (README, typos) can skip the ticket. Start their commit and PR title with `docs:` instead.
- The key is uppercase (`AIQA`), followed by a hyphen and the ticket number.
- In commits and PR titles, put a colon and a space after the key.
- Use lowercase words joined by hyphens for the short name in a branch.

CLAUDE.md follows the same rule (AIQA-12).
