# When something goes wrong

Every tool error ends with a "What to do" line. Follow it before trying anything else.
Common cases:

| Error code | What it means | What to do |
|---|---|---|
| `missing_client_id` | The server has no Yoto client ID. | Walk through setup.md. |
| `not_signed_in` | No Yoto session, or it was revoked. | `sign_in`. |
| `sign_in_expired` | The link was old or already used. | `sign_in` again for a fresh link. |
| `not_audio` | The link gave a web page, archive or something else. | Usually a login, paywall or "episode removed" page. Find the direct audio link (the feed's enclosure). |
| `blocked_url` | The link points into a private network. | Not allowed; use a public link or a local file path. |
| `too_large` / `track_too_long` | Over 100 MB or 60 minutes for one track. | Use a shorter version or the parent's own split files. |
| `over_card_limits` | The change would exceed 100 tracks / 5 hours / 500 MB. | Split across two cards. |
| `bad_track_number` | Track numbers moved. | `get_card` and use current numbers. |
| `yoto_http_429` | Yoto is rate limiting. | Wait a minute, then retry once. |
| `yoto_http_5xx` / `network_error` | Temporary problem. | Retry once; if it persists, tell the parent and stop. |
| `transcode_timeout` | Yoto did not finish processing a very long file. | Try that track again later, or a shorter file. |

## Principles

- Retry a failed step **once**. If it fails again the same way, explain and stop; do not
  loop.
- Never work around a safety refusal by finding another way to fetch the same thing.
- A failed job did not change the card. A `partial` job added everything that worked.
- If the parent says the player does not show changes: it needs to sync. Taking the card
  out and putting it back, or opening the card in the Yoto app, usually does it.
