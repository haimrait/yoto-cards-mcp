# Icons and covers

## Track icons (what the player shows)

The player's screen is 16x16 pixels, so every track gets a tiny pixel icon.

1. For each track, decide what it is *about*: the main character, animal, object or place,
   taken from the episode description or the song, not just the title.
2. `search_icons` with simple English words for that thing ("octopus", "rocket",
   "lullaby moon"). Try two or three different words when the first results are weak.
   Search words are English even when the content is not.
3. Prefer an icon that is clearly recognisable at that size over a clever one. A card can
   repeat an icon when several tracks really are about the same thing.
4. Apply them all at once with `set_track_icons` (`track` number + `icon`).
5. List your picks for the parent in one line each ("3. The Octopus - octopus icon"). If a
   pick is a guess (a character you could not identify), say so.

When nothing in the library fits, you can upload an image instead (`image_url` or
`image_path`). Yoto shrinks it to 16x16, so use bold, simple images with few colours on a
plain background; detailed pictures turn to mush.

## Covers (what the Yoto app shows)

The cover is the picture on the card in the parent's app.

- **Best:** the show's or album's own artwork, so the card looks like what the child
  already knows. Podcast feeds and album pages publish it; pass it as `image_url`.
- **Shape:** most cards are portrait, about 638 x 1011; use `cover_type: "podcast"` for
  square podcast art so Yoto crops it correctly.
- **Replacing a cover** asks the parent to confirm; the old one stays in the backup.

If the parent wants a printed sticker for the physical card, the cover image is the thing
to print: a card is 54 x 85.6 mm.
