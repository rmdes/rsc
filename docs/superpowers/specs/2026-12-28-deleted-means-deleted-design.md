# Deleted means deleted — design

**Status:** implemented · **Date:** 2026-12-28 · **Supersedes:**
`2026-08-13-delete-propagation-design.md` ("a removal is an edit")

## Problem

A removed post kept its row and its place in the timeline, with its text replaced
by a notice. Clearing spam therefore left one notice per spam post. Deleting an
account removed its posts here but told peers nothing.

## Rules

1. **One way to delete.** Author, moderator and account deletion all go through
   `terminallyDelete` (`core/src/logical/local.ts`): the post, its revisions and
   its origin bridge are destroyed. It is gone from every timeline, profile, feed,
   API and reply count, and it cannot be edited or replied to.
2. **Replies survive.** A deleted post with visible replies shows as the existing
   neutral "Post unavailable" placeholder in its thread. Without replies the
   thread is empty.
3. **Peers are told, readers here are not.** The deletion marker
   (`logical_deleted_local_v2`) keeps the author id and a notice. For 7 days the
   outbound feeds repeat the post's guid with only that notice, after the live
   items. Guest posts never federated, so they are never announced.
4. **A receiving RSC instance hides its copy** (`hidden_at`) when an item's content
   opens with a notice and the feed's host is the host of the item's permalink. A
   relay cannot delete another host's post. Older RSC versions and other readers
   show the notice as an ordinary edit.

## Migration 27

Finishes removals made the old way (row and retained revisions destroyed, notice
moved to the marker) and hides peers' notices already ingested. **Irreversible:**
the original text kept as an admin record for moderator removals is destroyed.

## Known limits

- A peer offline for more than 7 days keeps its copy.
- One feed announces at most 800 deletions; a larger purge announces the newest.
- The marker's note is public: it goes out in the feeds.
- This does not stop spam accounts from registering.
