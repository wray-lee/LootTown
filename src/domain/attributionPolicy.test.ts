import { describe, expect, it } from 'vitest';
import {
  ATTRIBUTION_POLICY_VERSION,
  attributeCommunity,
  GITHUB_GHOST_ID,
  MAX_LINKED_REPOSITORIES,
  type AuthoredCommit,
  type RepositorySnapshot,
} from './attributionPolicy.ts';

const synced = (id: number, syncedAt = '2026-11-18T10:00:00.000Z'): RepositorySnapshot =>
  ({ id, isPublic: true, syncStatus: 'complete', syncedAt });

const commit = (sha: string, repositoryId: number, authorGithubId: number | null, authorHandle: string | null,
  extra: Partial<AuthoredCommit> = {}): AuthoredCommit =>
  ({ sha, repositoryId, authorGithubId, authorHandle, committedAt: '2026-11-10T00:00:00.000Z', ...extra });

const sha = (n: number) => n.toString(16).padStart(40, '0');

describe('attribution-policy-v1: stable identity and SHA deduplication', () => {
  it('collapses a shared contributor and an overlapping SHA across two linked repos', () => {
    const { venue, coverage } = attributeCommunity({
      community: { id: 42, name: 'Synthetic Audio Guild' },
      repositories: [synced(101, '2026-11-18T09:00:00.000Z'), synced(102, '2026-11-18T11:00:00.000Z')],
      commits: [
        commit(sha(1), 101, 900001, 'synth-alice-old', { committedAt: '2026-11-01T09:00:00.000Z' }),
        commit(sha(1).toUpperCase(), 102, 900001, 'synth-alice', { committedAt: '2026-11-10T09:00:00.000Z' }),
      ],
    });

    expect(coverage).toBe('complete');
    expect(venue.coverage).toEqual({
      complete: true,
      lastSyncedAt: '2026-11-18T09:00:00.000Z',
      policyVersion: ATTRIBUTION_POLICY_VERSION,
    });
    expect(venue.people).toEqual([
      { githubId: 900001, handle: 'synth-alice', communityCommitCount: 1, eligible: true },
    ]);
  });

  it('adds distinct SHAs across repos and keeps a bounty-only participant at zero commits', () => {
    const { venue } = attributeCommunity({
      community: { id: 43, name: 'Synthetic Tooling Collective' },
      repositories: [synced(201), synced(202)],
      commits: [commit(sha(2), 201, 900002, 'synth-bob'), commit(sha(3), 202, 900002, 'synth-bob')],
      participants: [{ githubId: 900003, handle: 'synth-bounty-only' }],
    });

    expect(venue.people.map((person) => [person.githubId, person.communityCommitCount])).toEqual([
      [900002, 2],
      [900003, 0],
    ]);
  });

  it('rejects a community linking more than the 10-repository cap', () => {
    const repositories = Array.from({ length: MAX_LINKED_REPOSITORIES + 1 }, (_, index) => synced(400 + index));
    expect(() => attributeCommunity({ community: { id: 45, name: 'Oversized' }, repositories, commits: [] }))
      .toThrow(/exceeds the 10 linked-repository policy cap/);
  });

  it('rejects duplicate linked repositories and commits from outside the linked set', () => {
    expect(() => attributeCommunity({ community: { id: 46, name: 'Dup' }, repositories: [synced(1), synced(1)], commits: [] }))
      .toThrow(/Duplicate linked repository/);
    expect(() => attributeCommunity({ community: { id: 46, name: 'Dup' }, repositories: [synced(1)], commits: [commit(sha(4), 2, 900004, 'synth-dan')] }))
      .toThrow(/outside the linked set/);
  });
});

describe('attribution-policy-v1: exclusions', () => {
  it('excludes bots, unlinked authors, ghost accounts, private repos, and merge commits', () => {
    const { venue, excluded } = attributeCommunity({
      community: { id: 47, name: 'Synthetic Exclusions' },
      repositories: [synced(301), { id: 302, isPublic: false, syncStatus: 'complete', syncedAt: '2026-11-18T10:00:00.000Z' }],
      commits: [
        commit(sha(10), 301, 49699333, 'dependabot[bot]', { authorType: 'Bot' }),
        commit(sha(11), 301, 900005, 'renovate[bot]'),
        commit(sha(12), 301, null, null),
        commit(sha(13), 301, GITHUB_GHOST_ID, 'ghost'),
        commit(sha(14), 301, 900006, 'synth-merge', { parentCount: 2 }),
        commit(sha(15), 302, 900007, 'synth-private'),
        commit(sha(16), 301, 900008, 'synth-erin'),
      ],
    });

    expect(excluded).toEqual({ bots: 2, ghostAccounts: 1, unlinkedAuthors: 1, mergeCommits: 1 });
    expect(venue.coverage.complete).toBe(false); // the private repo makes coverage an error state
    expect(venue.people).toEqual([{ githubId: 900008, handle: 'synth-erin', communityCommitCount: null, eligible: true }]);
  });
});

describe('attribution-policy-v1: coverage and null-versus-zero', () => {
  it.each([
    ['partial', [{ id: 501, isPublic: true, syncStatus: 'partial', syncedAt: null }]],
    ['stale', [{ id: 502, isPublic: true, syncStatus: 'stale', syncedAt: '2026-11-01T00:00:00.000Z' }]],
    ['error', [{ id: 503, isPublic: true, syncStatus: 'error', syncedAt: null }]],
    ['partial', []],
  ] as const)('returns unknown counts for %s coverage', (expected, repositories) => {
    const { coverage, venue } = attributeCommunity({
      community: { id: 48, name: 'Synthetic Incomplete' },
      repositories: [...repositories],
      commits: repositories.length ? [commit(sha(20), repositories[0].id, 900009, 'synth-frank')] : [],
    });

    expect(coverage).toBe(expected);
    expect(venue.coverage.complete).toBe(false);
    expect(venue.coverage.lastSyncedAt).toBeNull();
    expect(venue.people[0]?.communityCommitCount ?? null).toBeNull();
  });

  it('keeps a complete-but-stale timestamp out of an incomplete projection', () => {
    const { venue } = attributeCommunity({
      community: { id: 49, name: 'Synthetic Mixed' },
      repositories: [synced(601), { id: 602, isPublic: true, syncStatus: 'stale', syncedAt: null }],
      commits: [],
    });
    expect(venue.coverage).toEqual({ complete: false, lastSyncedAt: null, policyVersion: ATTRIBUTION_POLICY_VERSION });
  });
});
