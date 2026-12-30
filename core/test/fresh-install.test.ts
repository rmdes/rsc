import { test, expect } from 'vitest'
import { createSqliteRepository } from '../src/storage/sqlite.ts'
import { createDatabaseContext } from '../src/logical/database.ts'
import { activateLogicalV2 } from '../src/logical/runtime.ts'
import { createLogicalStore } from '../src/logical/store.ts'

test('a brand-new database activates v2 on first boot and serves a post', async () => {
  const repo = await createSqliteRepository(':memory:')
  const db = createDatabaseContext(repo.raw)
  const now = new Date().toISOString()

  activateLogicalV2(db, now)

  const activation = db.read((tx) =>
    tx.prepare(`SELECT state FROM logical_activation_v2 WHERE singleton = 1`).get()
  ) as { state: string }
  expect(activation.state).toBe('active')

  // A fresh instance must actually be able to create and read a post through
  // the v2 path immediately after activation — not just report `active`.
  // This is the same call service.ts's v2 branch makes (createLocalPostAs).
  const author = await repo.createLocalUser({ handle: 'first', displayName: 'First' })
  const store = createLogicalStore(db)
  const dto = store.createLocalPost({ author, content: 'hello, fresh install', replyToId: null, now })
  expect(dto.id).toBeTruthy()

  const stored = await repo.getPost(dto.id)
  expect(stored?.content).toBe('hello, fresh install')
})
