// The one rule for whether a person's name or handle may be shown to others (spec
// 2026-12-28-approval-and-bans §3): approved, or approval is off, or nobody can sign
// in as them. `alias` is a `users` row in the surrounding query. Remote rows pass.
export const personVisibleSql = (alias: string): string =>
  `(${alias}.kind <> 'local' OR ${alias}.auth_user_id IS NULL OR ${alias}.approved_at IS NOT NULL
    OR EXISTS (SELECT 1 FROM instance_settings WHERE key = 'approval' AND value = 'off'))`
