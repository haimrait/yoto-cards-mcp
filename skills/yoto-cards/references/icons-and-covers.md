# Icons and covers

## Track icons (what the player shows)

The player's screen is 16x16 pixels, so every track gets a tiny pixel icon. Decide first
what each track is *about*: the main character, animal, object or place, taken from the
episode description or the song, not just the title. Then try these in order:

1. **Yoto's own library.** `search_icons` with simple English words for that thing
   ("octopus", "rocket", "lullaby moon"). Try two or three words when the first results are
   weak. Search words are English even when the content is not.
2. **An emoji turned into pixel art.** `make_icon` with `emoji: ["🐙"]`. Pass two to four
   candidates (`["🐙", "🦑"]`) to get numbered options in one preview. Emoji cover thousands
   of animals, foods, vehicles, objects, weather and faces. Use plain emoji without skin
   tone or gender variants; flags are not available.
3. **Draw it yourself.** For what neither covers (a Hebrew letter, a number, a particular
   character), `make_icon` with a `grid` of 16 rows of 16 characters and a `palette`:
   ```
   "palette": { "A": "#1565c0", "B": "#ffffff", "C": "#0d0d0d" },
   "grid": ["................", "......AAAA......", …16 rows…]
   ```
   `.` is transparent. Use 2-5 colours, a dark outline, and fill most of the 16x16 square;
   thin details vanish at this size.
4. **Edit an icon.** Every `make_icon` result includes each icon as a grid. To recolour an
   emoji or add a detail, change its grid or palette and call `make_icon` again.

**Always look at the preview** `make_icon` returns before using an icon: is it recognisable
at a glance, the right subject, not muddy? If not, try another emoji or adjust the grid.

Apply everything at once with `set_track_icons`: per track, `icon` (a `yoto:#…` from search
or a `draft:…` from make_icon) or `emoji` directly when you do not need a preview. Then
list your picks for the parent in one line each ("3. The Octopus: octopus icon"); if a
pick is a guess (a character you could not identify), say so.

Uploading a picture (`image_url` / `image_path`) also works, but Yoto shrinks it to 16x16
and detailed pictures turn to mush. Prefer the steps above.

## Covers (what the Yoto app shows)

The cover is the picture on the card in the parent's app.

- **Best:** the show's or album's own artwork, so the card looks like what the child
  already knows. `read_feed` returns the show's image; pass it as `image_url`.
- **Shape:** most cards are portrait, about 638 x 1011; use `cover_type: "podcast"` for
  square podcast art so Yoto crops it correctly.
- **Replacing a cover** asks the parent to confirm; the old one stays in the backup.

If the parent wants a printed sticker for the physical card, the cover image is the thing
to print: a card is 54 x 85.6 mm.
