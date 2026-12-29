# Contributing to Skill Switchboard

Issues and pull requests are welcome in English or Simplified Chinese.

Skill Switchboard follows **Desk over panel**: one canonical skill source in your vault, one-way complete local copies to configured agent directories, zero cloud service, zero network requests, and zero telemetry. Before adding new settings, runtimes, or UI chrome, open an issue to discuss scope.

## Reporting issues

Include your Obsidian version, operating system, target agent runtime, and the sanitized check output (without personal paths or vault names). For security concerns, see [SECURITY.md](./SECURITY.md).

## Development setup

Requires Node.js 22+.

```bash
npm ci
npm run verify
```

`npm run verify` runs the dependency audit, ESLint, test suite, and production build. For release metadata changes, also run `npm run validate:release` and `npm run test:release-validation`.

## Boundaries and review expectations

- Read [AGENTS.md](./AGENTS.md) and [REVIEW.md](./REVIEW.md) before touching path resolution, snapshot/rollback, retirement, or auto-distribution code.
- Keep all file access strictly bounded to configured directories, never write local agent edits back to the vault, and never introduce network requests or telemetry.
- Keep English and Simplified Chinese UI strings synced under `src/locales/`, and never commit `main.js`, `data.json`, or machine-local paths.

## License

Contributions are licensed under the MIT License (see [LICENSE](./LICENSE)).
