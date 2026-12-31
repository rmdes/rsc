import type { Tab } from './tabs'
import type { TimelineEntry } from './types'

// Whether a live entry belongs on this tab of the home page.
export function keepEvent(entry: TimelineEntry, tab: Tab): boolean {
  if (tab === 'local') return entry.source === 'local'
  if (tab === 'federated') return entry.classification?.federated ?? false
  if (tab === 'personal') return entry.classification?.personal ?? false
  return true
}

// Likes and bookmarks without words stand only in Following and on their author's page.
export const isQuiet = (entry: TimelineEntry, tab: Tab): boolean => tab !== 'personal' && !!entry.act && !entry.act.words && (entry.act.does === 'like' || entry.act.does === 'bookmark')
