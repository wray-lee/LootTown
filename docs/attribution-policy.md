# Contributor identity, commit attribution, and coverage policy (`attribution-policy-v1`)

Status: proposed authoritative specification for the DevLoot projection behind [issue #3](https://github.com/devloot-xyz/LootTown/issues/3). The executable reference reducer is `src/domain/attributionPolicy.ts`; its synthetic cross-repository fixtures are `src/domain/attributionPolicy.test.ts`. This policy does **not** claim that DevLoot serves a live endpoint, and it does not change any wire field in LootTown.

## 1. Identity

- A community contributor is keyed by the immutable numeric GitHub user ID (`githubId`), scoped to one community. Handles are display labels only.
- A community links **at most 10 public repositories**. More than 10, or two links to the same repository, is a configuration error, not something to truncate silently.
- A shared contributor or an identical commit SHA seen in two linked repositories yields **one** person and **one** counted SHA.
- A handle rename does not create a second identity: rows with the same `githubId` collapse, and the handle observed most recently is displayed (ties resolve lexicographically so output stays deterministic).
- Wallet addresses and Git author emails are never identity keys and never merge accounts.
- Identity carries uncertainty: one GitHub account is not proof of one human. Public output says "unique GitHub accounts", never "unique humans".

## 2. Exclusions

| Input | Rule | Result |
| --- | --- | --- |
| Bot accounts | GitHub user type `Bot`, or a login ending in `[bot]` | Excluded from `people[]` and from every count |
| Unlinked Git author | Commit author email not linked to a GitHub account (`githubId: null`) | Excluded; never merged into a synthetic "unknown" person |
| Deleted accounts | GitHub's shared `ghost` user (`githubId` 10137) | Excluded, because unrelated deleted authors would collapse into one avatar |
| `Co-authored-by:` trailers | Arbitrary, unverified emails | Not attributed in v1; only the primary commit author is counted |
| Merge commits | More than one parent | Not counted as authored work |
| Non-default branches | Anything not reachable from the default branch | Out of scope in v1 |
| Non-public repositories | Linked repository is private or becomes private | Never read; the community's coverage becomes `error` |
| Commits outside a linked repository | `repositoryId` not in the community's set | Rejected by the reducer, not silently ignored |

Exclusions are counted per reason in the reducer's `excluded` result so they stay auditable rather than silent.

## 3. Commit attribution and deduplication

- The attributed commit set for a person is the union of **distinct full 40-hex SHAs** (case-insensitive) authored by that `githubId` across the community's linked public repositories.
- Forks and mirrors that share history therefore contribute one SHA, not one per repository. Cherry-picks with new SHAs are separate commits.
- Attribution time window: full default-branch history available at the snapshot watermark `lastSyncedAt`. Commits after the watermark belong to the next snapshot.
- Any change to the repository set (add, remove, relink) invalidates the snapshot: until every repository completes a sync under the new set, coverage is not `complete`, so counts are `null`.
- Counts are a participation signal per [product rules](product.md), not a quality score.

## 4. Coverage

`coverage.complete` is `true` only when every linked public repository has a clean, non-truncated sync at the same snapshot and the watermark is within the freshness window (24 hours). Otherwise:

| State | Condition | `coverage.complete` | `communityCommitCount` |
| --- | --- | --- | --- |
| `complete` | All linked public repositories synced within 24h | `true` | Integer; `0` is valid only here |
| `partial` | A repository is still syncing, rate-limited, truncated, or the set is empty | `false` | `null` for every person |
| `stale` | Last complete sync is older than 24h | `false` | `null` for every person |
| `error` | A linked repository failed sync or is no longer public | `false` | `null` for every person |

Hard invariant, enforced by `parseVenueV1` and the reducer: when `coverage.complete` is `false`, every `communityCommitCount` is `null`; `lastSyncedAt` is `null` as well so an old watermark cannot be mistaken for fresh data. An empty or failed read is **unknown**, never zero. A person with non-commit evidence (for example a completed bounty) may legitimately have `0` only under `complete` coverage.

Refresh and provenance:

- Sync each linked repository at least every 6 hours; recompute on repository link changes and on merged bounty PRs.
- Project `coverage.policyVersion = "attribution-policy-v1"` on every row and `coverage.lastSyncedAt` = the **oldest** repository watermark in the snapshot.
- A snapshot is immutable once published; new data produces a new snapshot rather than mutating counts in place.

## 5. Retention, visibility, and what GitHub cannot prove

- Raw commit rows may be retained only as long as needed to rebuild the current snapshot; the public projection retains aggregates (`githubId`, `handle`, deduplicated count) and never raw emails, wallets, IP or session data.
- Only public repository data is projected. Private repository names, commits and members are never read into the projection, and no GitHub permission beyond public read is required.
- When a repository becomes private or a contributor asks for removal, the next snapshot omits that evidence and coverage reflects the loss instead of pretending the history is stable.
- GitHub cannot prove human uniqueness, cannot verify `Co-authored-by:` trailers, and cannot un-delete or disambiguate the shared `ghost` account. Counts are therefore "unique attributed GitHub accounts within the stated window", with `null` when coverage is unknown.
- Stale data is shown as stale (`coverage.complete: false`), never as a smaller or zero count.

## 6. Public fields and privacy review

| Field | Source | Classification | Review |
| --- | --- | --- | --- |
| `community.id`, `community.name` | Public DevLoot project listing | Public metadata | Already public; no PII |
| `coverage.complete`, `coverage.lastSyncedAt`, `coverage.policyVersion` | Sync metadata | Public operational | No tokens, stack traces, or private repository names |
| `people[].githubId` | Public GitHub numeric ID | Public identifier | Immutable, avoids emails and wallets |
| `people[].handle` | Public GitHub login | Public identifier | Renames update the label without duplicating the person |
| `people[].communityCommitCount` | Deduplicated public default-branch SHAs | Public aggregate | `null` unless coverage is complete |
| `people[].eligible` | Policy filter | Public boolean | No private flags, KYC, or wallet linkage |

Never projected: author/committer emails, wallet addresses, private repository data, session or IP metadata, unverified co-author emails.

## 7. Executable fixtures

`src/domain/attributionPolicy.test.ts` covers: a shared contributor with an overlapping SHA across two repositories (one identity, one counted SHA), handle rename, distinct SHAs summed across repositories, a bounty-only participant at zero under complete coverage, bots/unlinked/ghost/merge/private exclusions, `null` counts under partial, stale, error and empty coverage, the 10-repository cap, and rejection of duplicate links and out-of-set commits.

## 8. Mapping to the inspected DevLoot models

Source mapping follows the pinned inspection record in [contracts](contracts.md) (DevLoot source `8dd22dd`, read 2026-11-03), not a live production probe; the DevLoot repository is not publicly readable today, so this mapping could not be re-verified against source.

| Policy input | Inspected DevLoot model | Gap this policy closes |
| --- | --- | --- |
| Community | `Project` and its participant roles | `GET /api/projects/:id/people` groups by GitHub ID but exposes no community commit total |
| Linked repository set | `Project` ↔ `Repository` many-to-many; `AddCommunityRepositoryUseCase` 10-repo cap | Repository-set changes currently have no generation/coverage semantics |
| Contributor identity | Contributor index stores `githubId`, `contributions`, generation and sync metadata | Per-repo `contributions` cannot be summed into unique SHAs |
| Attribution evidence | Repository contributor snapshots | Snapshots have no GitHub ID, commit SHA, or coverage guarantee |
| Freshness | Participation `freshness.complete/lastSyncedAt` | Describes recent sync scope, not full-history attribution |

## 9. Open maintainer decisions

This document proposes, and does not decide: the 24-hour freshness SLA and 6-hour refresh cadence; whether `Co-authored-by` ever becomes attributed (it needs a verifiable source); and provider feasibility of syncing full default-branch commit history per linked repository. Until maintainers accept those, no live value should be presented as definitive venue size.
