# Finding audio that suits a child

When the parent asks for ideas ("something about space for my five-year-old"), you are
proposing, not acting. Nothing goes on a card until they choose.

## The child's profile

A profile makes suggestions personal and remembers what was already offered.

- `list_child_profiles` first; reuse an existing profile.
- If there is none, offer to make one and ask for everything **in one short message**: a
  nickname, birth month and year, the languages they listen in, what they love, anything to
  avoid, and how long they will sit for a story. Invite one line in the parent's own words
  ("obsessed with sharks since the summer").
- **Keep it minimal.** A nickname, never a surname. Month and year, never the full date.
  No school, town, photos or health details, even if offered; say you do not need them.
- Profiles are stored on this computer, and you read them, so they reach the AI provider of
  this chat; say so if the parent asks. The podcast search gets only search words and a
  country code, never the child's name or age.
  `delete_child_profile` removes everything about the child.

## Discover

`discover_content` with 3-8 short search phrases built from the interests, **in each of
the child's languages**, written the way a parent would search: "דינוזאורים לילדים",
"סיפורים לפני השינה", "dinosaurs for kids". A Hebrew-speaking child needs Hebrew phrases
and `country: "IL"`; English phrases only find English shows. Mix specific interests with
broader ones ("stories for kids").

The tool checks every show's real feed and leaves out explicit shows, topics to avoid,
shows without downloadable audio, and anything already suggested. Each candidate comes with
notes (language, still publishing, typical length).

Then **you** judge what the tool cannot: read each `about` for age-fit and tone. A show
for teenagers, or one that is really for parents, does not belong in the list however well
it matched. If little comes back, try other words or the other language, search the web
for shows the directory misses (broadcasters' and libraries' children's sections often
publish feeds), and ask the parent where they usually find shows. Check anything you find
with `read_feed` before proposing it.

## Propose

A short table: name, one line about it, typical episode length, and **why it suits this
child specifically** ("ten-minute animal stories, and she has been asking about sharks"),
plus whether it should be a new card or added to an existing one. "She likes animals" is
not a reason. Then wait.

Record each answer with `record_suggestion` (accepted or rejected), so a show is never
offered twice. An accepted show goes through the usual card workflow (making-a-card.md),
and is a good candidate for `follow_podcast`.
