## What changed

<!-- One sentence per area. -->

## Verification

<!-- Copy the commands and their real exit codes. "Ran the tests" is not a
     verification statement. -->

| Command                                                                | Result |
| ---------------------------------------------------------------------- | ------ |
| `pnpm check`                                                           |        |
| `pnpm lint`                                                            |        |
| `pnpm exec vitest run --project server`                                |        |
| `pnpm exec vitest run --project client`                                |        |
| `pnpm build`                                                           |        |
| `node scripts/contract-docs.ts --check` (contract changes only)        |        |
| `pnpm exec vitest run src/lib/server/contract` (contract changes only) |        |
| `deploy/verify-image.sh <tag>` (image changes only)                    |        |

## Residuals / registered items

<!-- What is deliberately not done, why, and where it is registered. Never leave
     this empty because "nothing" — a batch that changed nothing has no PR. -->

- [ ]

## Safety

- [ ] No secret, token, key or `.env` value appears in the diff, logs or this description.
- [ ] Contract surface touched (`deploy/contract.*`, `deploy/host-requirements.md`,
      `deploy/secret-inventory.json`, `src/lib/server/config/env-contract.ts`, `.env.example`)
      → the generated tables are regenerated and both contract gates above are green.
- [ ] No schema change without the coordination note (`notes/coordination/m6/`) approval.
- [ ] Destructive operations (delete/purge/reset) are called out above with their rollback.
