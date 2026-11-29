# Privacy

Yoto Cards is an independent, open-source tool that works with Yoto. It is not made by,
endorsed by, or affiliated with Yoto.

It runs on your own computer. The project has no server of its own, no analytics and no
tracking, and its developer receives nothing about you, your family or your cards.

## Kept on your computer

In the data folder, `~/.yoto-cards-mcp` (or wherever `YOTO_DATA_DIR` points), readable only by your
user account:

- your Yoto sign-in (access and refresh tokens; never your password)
- backups of your cards, taken before each change (25 per card)
- records of recent uploads, including file names and links (50)
- uploads and episode lists waiting for your tap on screen, including file names and links
  (dropped when used, or after 30 minutes), and for 30 days which upload each tap started
- child profiles, if you make any
- which podcasts your cards follow
- icon and cover drafts, and downloaded emoji artwork
- backups of player settings, if you use player control
- temporary downloads, deleted after each upload

Sticker sheets are saved as PDF files in your Downloads folder, or where you ask.

## Sent elsewhere

| To | What | When |
|---|---|---|
| **The AI app you chat with** and its AI provider | What you type, and what the tools return: card and track titles, file paths, player names, and **child profiles** (nickname, birth month, languages, interests, notes) | Whenever you use the tool. Their privacy terms apply |
| **Yoto** | The cards, audio, icons and covers you create or change; your sign-in; player commands and settings | When you ask for those things. Live player commands go through Yoto's player connection, hosted on Amazon Web Services |
| **Podcast hosts and websites** | A download request, so they see your internet address | When you add or check audio from a link or a feed |
| **Apple's podcast search** | Search words and a country code, or a show's Apple Podcasts ID. Not the child's name or age | When looking for shows or opening an Apple Podcasts link |
| **YouTube** (through yt-dlp, on your computer) | The video or playlist you asked for | Only when you use a YouTube link |
| **GitHub** | Which emoji picture is needed | The first time an emoji is turned into an icon |

## Children

Profiles are optional and made by a parent. Use a nickname, never a surname, and only the birth
month and year. Do not include a school, town, photos or health details. Because profiles are
read by the AI app you chat with, put nothing in them that you would not tell that app.

## Deleting

- Ask the assistant to delete a child's profile.
- Ask it to sign out to delete the stored Yoto sign-in.
- Delete the data folder to remove everything kept on your computer, including backups.
  Uninstalling the app or extension does not delete it.
- Cards stay in your Yoto account until you delete them there. Your AI app keeps its own
  chat history.

## Questions

Open an issue at <https://github.com/haimrait/yoto-cards-mcp/issues>. Do not include personal or
family details in it.
