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

### Animated icons

The player can loop a small animation instead of a still icon. Add `motion` to `make_icon`
(or to an `emoji` entry in `set_track_icons`):

| motion | suits |
|---|---|
| `bounce` | animals, balls, happy things |
| `wiggle` | creatures, giggles |
| `float` | balloons, clouds, space, fish |
| `pulse` | stars, hearts, lights, magic |
| `twinkle` | night, magic, treasure |
| `flip` | coins, cards, spinning things |

The preview shows every frame in a row; check the picture stays recognisable in each.
Use animation as a treat for a few tracks (the first track, a favourite, a bedtime story
with `twinkle`), not for every icon: a whole card of moving icons is busy. Offer it; do not
add it unasked.

## Covers (what the Yoto app shows)

The cover is the picture on the card in the parent's app, and what gets printed on a
sticker. Children's covers are colourful, cheerful and easy to read.

1. **Ask what they have in mind**, in one line: "What would you like on the cover? Or I can
   surprise you." Their words ("an octopus astronaut", "ציור של ים בלילה") are the brief.
2. **Find the real picture.** The show's or album's own artwork makes the card look like
   what the child already knows: `read_feed` returns the show's `image`; for music, the
   album art. Never redraw someone's artwork or a known character; put the real one on.
3. **Learn what is in the content** (episode titles and descriptions, song names) and pick
   3-5 concrete things: the octopus, the rocket, the moon. Not generic filler.
4. **Draw it** and pass `drawings` to `design_cover` (see "Drawing a cover" below). Make two
   or three that differ in idea and composition, not the same picture recoloured; the
   ready-made layouts fill the other places, so the parent always has four to choose from.
   Give `title` (in its own language), optionally `subtitle`, `artwork_url`, `decorations`
   and `hero_emoji`. When the card already exists, pass its `card_id`: apps with a cover
   picker then let the parent tap one. Wait for them to tap or to name a number; do not
   also call `set_cover` for a cover they set in the picker.
5. **Look at the preview yourself first.** Is each drawing recognisable at a glance, the
   title readable, nothing hidden behind it? Redraw a weak one before showing it.
6. **`set_cover`** with the chosen `cover: "cover:…"`. Replacing an existing cover asks
   the parent to confirm; the old one stays in the backup. To change one, keep what they
   liked and redraw the rest from their words.

### Drawing a cover

Each drawing is one `<svg viewBox="0 0 638 1011">`, plus an `idea` of a few words and
optionally `title_at`. Only shapes (`path`, `rect`, `circle`, `ellipse`, `line`,
`polyline`, `polygon`), `g`, `defs`, gradients and `clipPath`; colours as attributes. No
text, images, `style`, `use` or filters, and no `&`.

- **Background first, edge to edge**: sky, sea, space, a room, a forest. Then a middle
  layer (hills, waves, planets), then the character, then small things in front.
- **One big character** with a simple, friendly face (two eyes with a white glint, a smile,
  rosy cheeks), 300-450 px wide, around the middle or lower third.
- **Leave room for the title**: keep the top 300 px calm (sky, plain colour), or use
  `title_at: "bottom"` and keep the bottom calm. The subtitle takes the other end.
- **4-6 colours** that belong together, flat fills, a few gradients, soft shadows as
  half-transparent shapes. Thick rounded strokes read better than fine lines.
- Repeat small shapes for richness: stars, bubbles, leaves, confetti.

Uploading a ready-made image as the cover (`image_url` / `image_path`) also works: most
cards are portrait, about 638 x 1011; use `cover_type: "podcast"` for square art.

## Printed stickers for the physical cards

`make_labels` lays covers out on a PDF at real card size: 52 x 83.6 mm by default
(1 mm inside the 54 x 85.6 mm card, forgiving when sticking by hand; `size: "exact"` for full
size), rounded corners, a grey line to cut along, 11 per A4 sheet (`paper: "letter"` in the US
and Canada: 10). Two columns stand upright and one lies on its side, so cut each column out.
It returns a picture of the first page and saves the PDF (by default to the Downloads folder).

1. Ask which cards, and whether they want more than one copy of any. `list_cards` shows
   which have a cover; a card without one needs `design_cover` + `set_cover` first (or pass
   the chosen design straight to `make_labels` as `cover`).
2. Offer a track list for the back of the card: `face: "both"` (or `"track_list"`).
3. **Half-used sheets.** Ask whether the sticker sheet in the printer is already partly used.
   If so pass `skip` (places used). When a result says places are left, tell the parent to keep
   the sheet and remember the `skip` number for next time.
   Warn them once: only feed a used sheet back if its edges are whole and nothing is
   lifting, because a loose sticker can peel off inside the printer.
4. Tell the parent how to print, every time: **100% / "Actual size", never "Fit to page"**
   (or the stickers come out the wrong size); sticker paper of that size, matte is easiest to print on
   and survives small hands; the printer's rear or manual feed for thick paper. Not sure?
   Print once on plain paper: the line at the foot must measure 5 cm.
