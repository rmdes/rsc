// SQL for whether a remote item is visible, on the alias `li`. Here and not in projector.ts,
// because webmentions/store.ts builds its queries from it while the modules are still loading,
// and those two reach each other.

// Its twin in JS is ordinaryItemVisible in projector.ts, which says more.
export const ORDINARY_ITEM_VISIBLE_SQL = `li.hidden_at IS NULL AND li.structural_tombstone = 0`

// A delivery must be BOTH ordinary-eligible (governance allowed, some version's
// job reconciled/conflicted — same criterion as eligibleDeliveries/
// earliestEligibleVersion) AND have a presentation entry: gating on entry
// existence alone (governance-blind to job status) can admit a delivery whose
// job later regressed while its entry lingers, over-counting a row LIMIT
// cannot then render (projectRemote drops it), shorting the page.
export const REMOTE_VISIBLE = `EXISTS (SELECT 1 FROM logical_identity_keys_v2 ik JOIN deliveries_v2 d ON d.id = ik.key JOIN remote_sources_v2 s ON s.id = d.source_id WHERE ik.kind = 'delivery' AND ik.logical_item_id = li.id AND s.governance = 'allowed' AND EXISTS (SELECT 1 FROM presentation_entries_v2 pe WHERE pe.delivery_id = d.id) AND EXISTS (SELECT 1 FROM observation_versions_v2 v JOIN reconciliation_jobs_v2 j ON j.observation_version_id = v.id AND j.kind = 'observation' WHERE v.delivery_id = d.id AND j.status IN ('reconciled', 'conflicted')))`

// `id`: of a like, bookmark or RSVP without words of its own. Only for those who follow, never in
// public timelines. Its twin in JS is isBareLike in acts.ts.
export const bareLike = (id: string): string => `EXISTS (SELECT 1 FROM item_acts a WHERE a.logical_item_id = ${id} AND a.words = 0 AND a.does IN ('like', 'bookmark', 'rsvp'))`
