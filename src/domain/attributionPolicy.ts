import { parseVenueV1, type VenueV1 } from '../contracts/venue.ts';

export const ATTRIBUTION_POLICY_VERSION = 'attribution-policy-v1';
export const MAX_LINKED_REPOSITORIES = 10;
export const GITHUB_GHOST_ID = 10137;

export type CoverageState = 'complete' | 'partial' | 'stale' | 'error';

export interface RepositorySnapshot {
  id: number;
  isPublic: boolean;
  syncStatus: CoverageState;
  syncedAt: string | null;
}

export interface AuthoredCommit {
  /** Full 40-hex SHA; matched case-insensitively. */
  sha: string;
  repositoryId: number;
  /** null when the Git author email is not linked to a GitHub account. */
  authorGithubId: number | null;
  authorHandle: string | null;
  authorType?: 'User' | 'Bot';
  /** Git parent count; 2 or more marks a merge commit. Defaults to 1. */
  parentCount?: number;
  committedAt: string;
}

export interface AttributionInput {
  community: { id: number; name: string };
  repositories: RepositorySnapshot[];
  commits: AuthoredCommit[];
  /** Linked identities with non-commit evidence, e.g. completed bounties or ownership. */
  participants?: Array<{ githubId: number; handle: string }>;
}

export interface AttributionResult {
  coverage: CoverageState;
  venue: VenueV1;
  /** Excluded commits by reason, so exclusions stay auditable instead of silent. */
  excluded: { bots: number; ghostAccounts: number; unlinkedAuthors: number; mergeCommits: number };
}

function coverageState(repositories: RepositorySnapshot[]): CoverageState {
  // An empty repository set is unknown participation, not zero.
  if (repositories.length === 0) return 'partial';
  if (repositories.some((repo) => !repo.isPublic || repo.syncStatus === 'error')) return 'error';
  if (repositories.some((repo) => repo.syncStatus === 'partial' || repo.syncedAt === null)) return 'partial';
  if (repositories.some((repo) => repo.syncStatus === 'stale')) return 'stale';
  return 'complete';
}

function isBot(handle: string, type?: 'User' | 'Bot'): boolean {
  return type === 'Bot' || handle.toLowerCase().endsWith('[bot]');
}

function watermark(repositories: RepositorySnapshot[]): string | null {
  const syncedAt = repositories
    .map((repo) => repo.syncedAt)
    .filter((value): value is string => value !== null)
    .sort();
  return syncedAt.length === repositories.length ? syncedAt[0] : null;
}

/**
 * Reference reducer for docs/attribution-policy.md (attribution-policy-v1).
 * Deterministic; it never fabricates counts when coverage is incomplete.
 */
export function attributeCommunity(input: AttributionInput): AttributionResult {
  if (input.repositories.length > MAX_LINKED_REPOSITORIES) {
    throw new Error(`Community ${input.community.id} exceeds the ${MAX_LINKED_REPOSITORIES} linked-repository policy cap`);
  }
  const repositoryIds = new Set<number>();
  for (const repo of input.repositories) {
    if (!Number.isSafeInteger(repo.id) || repo.id <= 0) throw new Error('Invalid repository ID');
    if (repositoryIds.has(repo.id)) throw new Error(`Duplicate linked repository ${repo.id}`);
    repositoryIds.add(repo.id);
  }
  for (const commit of input.commits) {
    if (!repositoryIds.has(commit.repositoryId)) {
      throw new Error(`Commit ${commit.sha} references a repository outside the linked set`);
    }
  }

  const coverage = coverageState(input.repositories);
  const publicRepositories = new Set(input.repositories.filter((repo) => repo.isPublic).map((repo) => repo.id));
  const excluded = { bots: 0, ghostAccounts: 0, unlinkedAuthors: 0, mergeCommits: 0 };
  const people = new Map<number, { handle: string; observedAt: number; shas: Set<string> }>();

  for (const participant of input.participants ?? []) {
    if (!Number.isSafeInteger(participant.githubId) || participant.githubId <= 0) throw new Error('Invalid GitHub ID');
    const handle = participant.handle.trim();
    if (!handle) throw new Error('Participant handle must not be empty');
    if (participant.githubId === GITHUB_GHOST_ID || isBot(handle)) continue;
    if (!people.has(participant.githubId)) people.set(participant.githubId, { handle, observedAt: 0, shas: new Set() });
  }

  for (const commit of input.commits) {
    if (!publicRepositories.has(commit.repositoryId)) continue; // private repository evidence is never read
    if ((commit.parentCount ?? 1) > 1) {
      excluded.mergeCommits++;
      continue;
    }
    if (commit.authorGithubId === null || !Number.isSafeInteger(commit.authorGithubId) || commit.authorGithubId <= 0) {
      excluded.unlinkedAuthors++;
      continue;
    }
    const handle = (commit.authorHandle ?? '').trim();
    if (!handle) throw new Error(`Commit ${commit.sha} has a GitHub ID without a handle`);
    if (commit.authorGithubId === GITHUB_GHOST_ID || handle.toLowerCase() === 'ghost') {
      excluded.ghostAccounts++;
      continue;
    }
    if (isBot(handle, commit.authorType)) {
      excluded.bots++;
      continue;
    }
    const sha = commit.sha.trim().toLowerCase();
    if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`Commit ${commit.sha} has an invalid SHA`);
    const observedAt = Date.parse(commit.committedAt);
    if (Number.isNaN(observedAt)) throw new Error(`Commit ${commit.sha} has an invalid committedAt`);

    const person = people.get(commit.authorGithubId);
    if (!person) {
      people.set(commit.authorGithubId, { handle, observedAt, shas: new Set([sha]) });
      continue;
    }
    person.shas.add(sha);
    // The handle is display-only; latest observation wins, ties break lexicographically for determinism.
    if (observedAt > person.observedAt || (observedAt === person.observedAt && handle < person.handle)) {
      person.handle = handle;
      person.observedAt = observedAt;
    }
  }

  const complete = coverage === 'complete';
  const venue = parseVenueV1({
    schemaVersion: 1,
    community: input.community,
    coverage: {
      complete,
      lastSyncedAt: complete ? watermark(input.repositories) : null,
      policyVersion: ATTRIBUTION_POLICY_VERSION,
    },
    people: [...people.entries()]
      .sort(([a], [b]) => a - b)
      .map(([githubId, person]) => ({
        githubId,
        handle: person.handle,
        communityCommitCount: complete ? person.shas.size : null,
        eligible: true,
      })),
  });

  return { coverage, venue, excluded };
}
