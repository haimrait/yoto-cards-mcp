# Editing cards and undoing changes

Always `get_card` first: track numbers are positions, and they change when tracks are
added, moved or removed. Never reuse numbers from earlier in the conversation after a
change.

| Change | Tool | Notes |
|---|---|---|
| Title of one track | `rename_track` | Keep the content's language. |
| Move one track | `move_track` | Others shift to make room. |
| New order for all | `reorder_tracks` | `order` lists every current number once. |
| Remove tracks | `remove_tracks` | Confirms with the parent. |
| Card title, description, category, ages, languages | `update_card_details` | |
| What happens when a track ends | `update_card_details` `autoadvance` | `next` (default), `repeat`, `none`. |
| Delete the whole card | `delete_card` | Confirms with the parent; a backup is kept. |

Each edit re-reads the latest version of the card before changing it, so edits made in the
Yoto app in the meantime are kept.

## Undo

Before every change this server makes, it saves the card's previous version (the last 25
per card).

1. `list_backups` with the card ID. Each backup says when it was made and what change
   followed it ("before removing tracks 3, 4").
2. Pick the one just before the unwanted change and `restore_card`. The parent confirms.
3. Restoring is itself backed up, so a wrong restore can be undone the same way.

A deleted card can be restored too, but it comes back as a new card with a new ID; the
physical card that was linked to it needs linking again in the Yoto app.

Backups only cover changes made through this server, and they live on the computer (or
server) that made them.
