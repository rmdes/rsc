import { test, expect } from 'vitest'
import { keepEvent } from './lens'
import type { TimelineEntry } from './types'

const entry = (authorId: string): TimelineEntry => ({ id: 'p', title: null, content: 'x', url: null, publishedAt: '', source: 'remote', author: { id: authorId, handle: 'h', displayName: 'H', kind: 'remote' } })

test('the public tab keeps everything', () => {
  expect(keepEvent(entry('a'), 'public')).toBe(true)
})

test('the local tab keeps only local posts', () => {
  expect(keepEvent({ ...entry('a'), source: 'local' }, 'local')).toBe(true)
  expect(keepEvent(entry('a'), 'local')).toBe(false)
})

test('the federated tab keeps entries by classification.federated', () => {
  expect(keepEvent({ ...entry('a'), classification: { personal: false, federated: true } }, 'federated')).toBe(true)
  expect(keepEvent({ ...entry('a'), classification: { personal: true, federated: false } }, 'federated')).toBe(false)
  expect(keepEvent(entry('a'), 'federated')).toBe(false)
})

// D3: a followed remote publisher carries no local user id — the personal tab
// keys off classification.personal alone, which the projector always sets.
test('the personal tab keeps entries by classification.personal regardless of author id', () => {
  expect(keepEvent({ ...entry('remote-pub'), classification: { personal: true, federated: false } }, 'personal')).toBe(true)
  expect(keepEvent({ ...entry('remote-pub'), classification: { personal: false, federated: true } }, 'personal')).toBe(false)
})
