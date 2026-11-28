# Controlling Yoto players

Only available when the parent switched player control on (the `list_players` tool exists).
If it is missing and the parent asks for it, explain it is optional and point to the README
section "Player control (optional)": it needs extra Yoto permissions, and Yoto does not
verify apps that control players.

**There may be a child next to the player.** Act only when the parent asks, in this
conversation, for that specific thing. Never start, stop or change anything on your own
initiative, and never as part of another task. Every command and settings change asks the
parent to confirm.

## What you can do

| The parent wants to… | Tool |
|---|---|
| See their players | `list_players` |
| Know what is playing, battery, volume | `player_status` |
| Play a card (or from a track), pause, resume, stop | `control_player` |
| Change the volume now | `control_player` `action: "volume"` (gentle: 20-40% for bedtime) |
| Night light colour now | `control_player` `action: "night_light"`, `"#rrggbb"` or `"off"` |
| Stop playing after a while | `control_player` `action: "sleep_timer"`, minutes (0 cancels) |
| Lasting settings: night-light colours, day/night times, volume limits, alarms | `player_settings`, then `change_player_settings` |

Players are named the way the family named them ("Bedroom"); use that name.

## Good habits

- Check `player_status` before acting if it matters what is happening (a story mid-way).
- Bedtime: a warm, dim night light (e.g. `#331100`), modest volume, a sleep timer.
- Alarms play a card or the player's own sound, at a gentle volume (1-8); say which days
  and time back to the parent in plain words before confirming.
- A player that is offline cannot be controlled: it needs to be switched on and on wifi.
- If a command is "sent but not confirmed", check `player_status` after a few seconds
  rather than sending it again.
- Settings changes keep a backup of the previous settings on this computer; say so if the
  parent worries about breaking something.
