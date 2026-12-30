import type BetterSqlite3 from 'better-sqlite3'

// Vertical 1 and Vertical 2 share one SQLite transaction boundary. read()/write()
// are thin wrappers over the sqlite.ts house idiom
// (`raw.transaction(fn).deferred()` / `.immediate()`). A tx IS the raw
// connection — better-sqlite3 has no separate handle — so ReadTx/WriteTx are
// aliases of the database, exactly what the V1 ledger helpers
// (checkCommand/storeCommand/reapSourceIfOrphaned) already accept. A write()
// inside a write() is SAVEPOINT-safe natively; no nesting-rejection machinery
// (rev 4, VP2).
export type ReadTx = BetterSqlite3.Database
export type WriteTx = BetterSqlite3.Database

export interface DatabaseContext {
  raw: BetterSqlite3.Database
  read<T>(fn: (tx: ReadTx) => T): T
  write<T>(fn: (tx: WriteTx) => T): T
}

export function createDatabaseContext(raw: BetterSqlite3.Database): DatabaseContext {
  return {
    raw,
    read: (fn) => raw.transaction(() => fn(raw)).deferred(),
    write: (fn) => raw.transaction(() => fn(raw)).immediate(),
  }
}

const kept = new WeakMap<BetterSqlite3.Database, Map<string, BetterSqlite3.Statement>>()

// tx.prepare for a query that a loop asks once per entry of a feed. Every prepared statement
// holds memory outside the heap until the event loop turns, and the drains do not let it turn.
// For constant SQL that is read with .get() or .all(); never .pluck() or .iterate() on it,
// which the next caller would find changed or busy.
export function keptQuery(tx: ReadTx, sql: string): BetterSqlite3.Statement {
  let mine = kept.get(tx)
  if (!mine) kept.set(tx, mine = new Map())
  let st = mine.get(sql)
  if (!st) mine.set(sql, st = tx.prepare(sql))
  return st
}
