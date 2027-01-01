import type { FetchReason } from './fetch-reason.ts'
import type { DeletePreview } from '../logical/delete-source.ts'
export class DomainError extends Error {}

export class HandleTakenError extends DomainError {}

export type UserKind = 'local' | 'remote'
export type PostSource = 'local' | 'remote'
export type FeedType = 'person' | 'webfeed' | 'instance'

export interface User {
  id: string
  kind: UserKind
  handle: string
  displayName: string
  feedUrl: string | null
  createdAt: string
  authUserId: string | null
  feedType?: FeedType | null
}

export interface Post {
  id: string
  authorId: string
  source: PostSource
  guid: string
  title: string | null
  content: string
  url: string | null
  publishedAt: string
  createdAt: string
  inReplyTo?: string | null
  inReplyToPostId?: string | null
  threadRootId?: string | null
  sourceName?: string | null      // per-item attribution from aggregate feeds (RSS <source url>name</source>)
  sourceFeedUrl?: string | null
  contentMarkdown?: string | null // incoming source:markdown, verbatim (remote); null otherwise
  editedAt?: string | null
  replyContextAuthor?: string | null
  replyContextSnippet?: string | null
}

export interface NewLocalUser { handle: string; displayName: string; authUserId?: string }
export interface NewRemoteUser { handle: string; displayName: string; feedUrl: string; feedType?: FeedType }
// The JSON a local write returns (POST /posts, PATCH /posts/:id and their /me
// twins): the stored post plus its author. A frozen wire shape — mcp/src/tools.ts
// reads post.id/post.url from it — so it changes only with the API.
export type PostWithAuthor = Post & { author: User }

export type PushProtocol = 'websub' | 'rsscloud'

export interface Subscription {
  id: string
  protocol: PushProtocol
  topic: string
  callback: string
  callbackHost: string
  secret: string | null
  expiresAt: string
  createdAt: string
}

// --- v2 source-control plane ---

export type AttributionMode = 'single_publisher' | 'aggregate'
export type SourceOperation = 'enabled' | 'paused'
export type SourceGovernance = 'allowed' | 'quarantined' | 'blocked'
export type FederationStatus = 'pending' | 'approved'
export type SourceSubscriptionState = 'active' | 'pending' | 'pending_review'
// TS enum narrowed to each vertical's actual emitters; the SQL CHECKs keep all
// nine foundation values (rev 5, V4 §10 pin). V3 re-adds 'false_positive'
// (restore's first emitter) and 'remediated' (tombstone unblock's first
// emitter). V4 re-adds the last one, 'migration_review' — first emitted by the
// legacy conversion.
export type AuditCategory =
  | 'spam' | 'abuse' | 'illegal_content' | 'compromised_source'
  | 'migration_review' | 'operator_policy' | 'false_positive' | 'remediated' | 'other'

export interface RemoteSource {
  id: string
  canonicalUrl: string
  attributionMode: AttributionMode
  operation: SourceOperation
  governance: SourceGovernance
  provenance: 'user_subscription' | 'opml' | 'admin_federation' | 'origin_verification' | 'migration'
  provenanceNote: string | null
  adminRetained: boolean
  overridden: boolean
  createdAt: string
}
export interface FederationRelationship {
  sourceId: string
  status: FederationStatus
  provenanceNote: string | null
  createdAt: string
  updatedAt: string
}
export interface SourceSubscription {
  id: string
  ownerId: string
  sourceId: string
  state: SourceSubscriptionState
  createdAt: string
}
export interface CommandEnvelope {
  // V4 re-adds 'ops' (the operator-token federation route), matching the CHECK
  actorScope: 'owner' | 'administrator' | 'ops' | 'system'
  actorId: string
  commandId: string
  requestFingerprint: string
}
export interface SourceAuditEvent {
  id: string
  sourceId: string
  commandId: string
  actorId: string | null
  // V4 re-adds 'operator_token', matching the CHECK
  actorKind: 'administrator' | 'operator_token' | 'system'
  action: string
  category: AuditCategory | null
  note: string | null
  resultJson: string
  createdAt: string
}
export interface OwnerSourceFollow {
  sourceId: string
  url: string
  attributionMode: AttributionMode
  subscriptionState: SourceSubscriptionState
  availability: 'available' | 'awaiting_review' | 'unavailable'
  name?: string // what the feed calls itself, once it was read
  logo?: string
  isPerson?: true // a member of a connected site
  problem?: SourceProblem
}
// Why a feed brings nothing. 'forwards': to another feed here. Null: failed before reasons were recorded.
export interface SourceProblem { reason: FetchReason | 'forwards' | null; status: number | null; lastReadAt: string | null }
export interface PublicLocalFollow {
  kind: 'local'
  id: string
  handle: string
  displayName: string
  avatar?: string // the version of their picture
}
export interface PublicSourceFollow {
  kind: 'source'
  sourceId: string
  url: string
  displayName: string
  logo?: string
  isPerson?: true // a member of a connected site
}
export type PublicFollowingEntry = PublicLocalFollow | PublicSourceFollow
export interface OwnerFollowingView {
  localFollows: PublicLocalFollow[]
  sourceSubscriptions: OwnerSourceFollow[]
}
export interface ListedUser { id: string; handle: string; displayName: string; kind: 'local' | 'remote'; emailVerified: boolean | null; createdAt: string; feedUrl: string | null; isGuest: boolean; isWaiting: boolean; banDomain: string | null }
export interface Page<T> { items: T[]; nextCursor: string | null }
export type SourceStatus = 'blocked' | 'pending' | 'quarantined' | 'paused' | 'revoked' | 'active'
export interface SourceSummary {
  group: 'instance' | 'author' | 'feed'
  status: SourceStatus
  name: string // latest known publisher name of a feed, else its host
  lastFetchedAt: string | null
  source: RemoteSource
  federationStatus: 'none' | FederationStatus
  subscriptionCounts: { active: number; pending: number; pendingReview: number }
  // V1-deferred, first written here. Null throughout while the v2 push tables
  // are empty; the lease itself lands in V4 Task 2/3.
  push: PushSummary
  retention: 'instance_member' | 'verified_origin' | 'audit_history' | 'admin_retained' | 'reapable' | null
  addedBy: { handle: string; displayName: string }[]
  problem?: SourceProblem
}
export interface PushSummary {
  mode: PushProtocol | null
  state: 'pending' | 'active' | null // two-state union (spec 1.2/1.5)
  endpointFingerprint: string | null // sha256(endpoint) first 16 hex — non-secret
}
export interface SourceDetail extends SourceSummary {
  // What Delete would take; null when it is refused (author of a connected instance).
  deletePreview: DeletePreview | null
  latestAudit: SourceAuditEvent | null
  pushExpiresAt: string | null
}
export type SourceTransitionResult =
  | {kind:'applied'; source:RemoteSource; audit:SourceAuditEvent}
  | {kind:'unknown'|'conflict'}
