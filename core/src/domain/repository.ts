import type { LogicalStore } from '../logical/store.ts'
import type { SqliteRepository } from '../storage/sqlite.ts'

export type Repository = SqliteRepository

// The one store call the auth-user sweeps make (cascading account deletion).
export type AccountDeleter = Pick<LogicalStore, 'deleteLocalAccount'>
