import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';

import type { App } from '../../app.js';
import { formatDuration } from '../../cards/edit.js';
import { describeSettings, type PlayerAction } from '../../players/players.js';
import { UserFacingError } from '../../util/errors.js';
import { confirmAction } from '../confirm.js';
import { ok } from '../respond.js';
import { defineTool, READ_ONLY, WRITE } from '../tool.js';
import { CardIdInput } from './shared.js';

const PlayerInput = z.string().min(1).max(64).describe('The player\'s name (as in list_players) or its ID.');
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

function describeAction(a: PlayerAction, cardTitle?: string): string {
  switch (a.action) {
    case 'play_card':
      return `start playing "${cardTitle ?? a.cardId}"`;
    case 'volume':
      return `set the volume to ${a.percent}%`;
    case 'night_light':
      return a.colour === 'off' ? 'turn the night light off' : `set the night light to ${a.colour}`;
    case 'sleep_timer':
      return a.minutes === 0 ? 'cancel the sleep timer' : `stop playing in ${a.minutes} minute(s)`;
    default:
      return a.action;
  }
}

/**
 * Registered only when YOTO_PLAYER_CONTROL is on: these need extra Yoto
 * permissions, and Yoto does not verify apps that use them.
 */
export function registerPlayerTools(server: McpServer, app: App): void {
  defineTool(
    server,
    'list_players',
    {
      title: 'List Yoto players',
      description: 'The family\'s Yoto players: name, whether it is online, and its ID.',
      input: z.object({}),
      annotations: READ_ONLY,
    },
    async () => {
      const devices = await app.players.list();
      if (!devices.length) return ok('No players are linked to this Yoto account.');
      return ok(`${devices.length} player(s).`, devices.map(d => ({ name: d.name, online: d.online ?? 'unknown', playerId: d.deviceId, type: d.deviceType })));
    },
  );

  defineTool(
    server,
    'player_status',
    {
      title: 'What a player is doing',
      description: 'Ask a player what it is doing right now: playing or paused, which card and track, volume, battery, sleep timer, night light.',
      input: z.object({ player: PlayerInput }),
      annotations: READ_ONLY,
    },
    async ({ player }) => {
      const device = await app.players.find(player);
      const s = await app.players.status(device);
      const parts: string[] = [];
      parts.push(s.playing ? `"${device.name}" is ${s.playing.status}${s.playing.track ? ` "${s.playing.track}"` : ''}` : `"${device.name}" is idle`);
      if (s.volume !== undefined) parts.push(`volume ${s.volume}%`);
      if (s.battery !== undefined) parts.push(`battery ${s.battery}%${s.charging ? ' (charging)' : ''}`);
      if (s.sleepTimerSeconds) parts.push(`sleep timer ${formatDuration(s.sleepTimerSeconds)} left`);
      return ok(`${parts.join(', ')}.`, s);
    },
  );

  defineTool(
    server,
    'control_player',
    {
      title: 'Control a player',
      description:
        'Make a player do something now: play a card (`card_id`, optionally a track), pause, resume, stop, set the volume, set the night light ' +
        '(a colour like "#ff8800", or "off"), or set a sleep timer in minutes (0 cancels). There may be a child next to the player: only act when ' +
        'the parent asked for it, keep volumes gentle, and the parent confirms each command.',
      input: z.object({
        player: PlayerInput,
        action: z.enum(['play_card', 'pause', 'resume', 'stop', 'volume', 'night_light', 'sleep_timer']),
        card_id: CardIdInput.optional(),
        track: z.number().int().min(1).max(100).optional().describe('With play_card: start at this track number.'),
        volume_percent: z.number().int().min(0).max(100).optional(),
        colour: z.string().optional().describe('With night_light: "#rrggbb" or "off".'),
        minutes: z.number().min(0).max(600).optional().describe('With sleep_timer.'),
        confirm: z.boolean().optional().describe('Only set true after the parent explicitly asked for this in this conversation.'),
      }),
      annotations: WRITE,
    },
    async ({ player, action, card_id, track, volume_percent, colour, minutes, confirm }, ctx) => {
      let a: PlayerAction;
      let cardTitle: string | undefined;
      if (action === 'play_card') {
        if (!card_id) throw new UserFacingError('bad_command', 'play_card needs card_id.');
        const card = await app.cards.get(card_id);
        cardTitle = card.title;
        const chapter = track ? card.content.chapters[track - 1] : undefined;
        if (track && !chapter) throw new UserFacingError('bad_track_number', `"${card.title}" has no track ${track}.`);
        a = { action, cardId: card_id, ...(chapter ? { chapterKey: chapter.key, trackKey: chapter.tracks[0]?.key ?? '01' } : {}) };
      } else if (action === 'volume') {
        if (volume_percent === undefined) throw new UserFacingError('bad_command', 'volume needs volume_percent.');
        a = { action, percent: volume_percent };
      } else if (action === 'night_light') {
        if (!colour) throw new UserFacingError('bad_command', 'night_light needs colour ("#rrggbb" or "off").');
        a = { action, colour };
      } else if (action === 'sleep_timer') {
        if (minutes === undefined) throw new UserFacingError('bad_command', 'sleep_timer needs minutes (0 cancels).');
        a = { action, minutes };
      } else {
        a = { action };
      }
      const device = await app.players.find(player);
      const what = describeAction(a, cardTitle);
      const decision = confirmAction(server, ctx, `On "${device.name}": ${what}?`, confirm);
      if (!decision.confirmed) return decision.result;
      const result = await app.players.command(device, a);
      return ok(
        result === 'ok'
          ? `Done: "${device.name}" will ${what}.`
          : `Sent to "${device.name}" (${what}), but the player did not confirm. Check with player_status in a moment.`,
      );
    },
  );

  defineTool(
    server,
    'player_settings',
    {
      title: 'Show player settings',
      description: 'A player\'s night-light colours, day and night start times, volume limits and alarms.',
      input: z.object({ player: PlayerInput }),
      annotations: READ_ONLY,
    },
    async ({ player }) => {
      const device = await app.players.find(player);
      return ok(`Settings of "${device.name}".`, describeSettings(await app.players.settings(device)));
    },
  );

  defineTool(
    server,
    'change_player_settings',
    {
      title: 'Change player settings',
      description:
        'Change a player\'s lasting settings: night-light colour for day and night ("#rrggbb" or "off"), when day and night start ("HH:MM"), ' +
        'volume limits for day and night (levels 1-16), add an alarm that plays a card (days, "HH:MM", gentle volume 1-8) or remove one by number ' +
        '(see player_settings). Everything else on the player is kept, a backup of the previous settings is saved, and the parent confirms.',
      input: z.object({
        player: PlayerInput,
        night_light_day: z.string().optional(),
        night_light_night: z.string().optional(),
        day_starts: z.string().optional(),
        night_starts: z.string().optional(),
        max_volume_day: z.number().int().min(1).max(16).optional(),
        max_volume_night: z.number().int().min(1).max(16).optional(),
        add_alarm: z
          .object({
            days: z.array(z.enum(DAYS)).min(1).max(7),
            time: z.string().describe('"HH:MM", 24-hour.'),
            card_id: CardIdInput.optional().describe('Card to play; without it the player\'s own alarm sound.'),
            volume: z.number().int().min(1).max(8).optional(),
          })
          .optional(),
        remove_alarm: z.number().int().min(1).max(10).optional(),
        confirm: z.boolean().optional().describe('Only set true after the parent explicitly asked for this in this conversation.'),
      }),
      annotations: WRITE,
    },
    async (args, ctx) => {
      const change = {
        ...(args.night_light_day !== undefined ? { nightLightDay: args.night_light_day } : {}),
        ...(args.night_light_night !== undefined ? { nightLightNight: args.night_light_night } : {}),
        ...(args.day_starts ? { dayStarts: args.day_starts } : {}),
        ...(args.night_starts ? { nightStarts: args.night_starts } : {}),
        ...(args.max_volume_day ? { maxVolumeDay: args.max_volume_day } : {}),
        ...(args.max_volume_night ? { maxVolumeNight: args.max_volume_night } : {}),
        ...(args.add_alarm
          ? { addAlarm: { days: args.add_alarm.days, time: args.add_alarm.time, ...(args.add_alarm.card_id ? { cardId: args.add_alarm.card_id } : {}), ...(args.add_alarm.volume ? { volume: args.add_alarm.volume } : {}), enabled: true } }
          : {}),
        ...(args.remove_alarm ? { removeAlarm: args.remove_alarm } : {}),
      };
      if (Object.keys(change).length === 0) throw new UserFacingError('nothing_to_change', 'Say what to change.');
      const device = await app.players.find(args.player);
      const summary = Object.entries(change)
        .map(([k, v]) => `${k} → ${typeof v === 'object' ? JSON.stringify(v) : v}`)
        .join('; ');
      const decision = confirmAction(server, ctx, `Change settings on "${device.name}": ${summary}?`, args.confirm);
      if (!decision.confirmed) return decision.result;
      const { config } = await app.players.changeSettings(device, change);
      return ok(`Updated "${device.name}". The previous settings were backed up on this computer.`, describeSettings(config));
    },
  );
}
