import type { Store } from '../storage/store.js';
import { KeyedMutex } from '../util/async.js';
import { UserFacingError } from '../util/errors.js';
import type { YotoClient } from '../yoto/client.js';
import type { Device, DeviceConfig } from '../yoto/types.js';
import { type PlayerLink, type PlayerMessage, topic } from './link.js';

export type PlayerAction =
  | { action: 'play_card'; cardId: string; chapterKey?: string; trackKey?: string }
  | { action: 'pause' | 'resume' | 'stop' }
  | { action: 'volume'; percent: number }
  | { action: 'night_light'; colour: string }
  | { action: 'sleep_timer'; minutes: number };

export interface PlayerStatus {
  battery?: number;
  charging?: boolean;
  volume?: number;
  playing?: { status: string; cardId?: string; track?: string; chapter?: string; positionSeconds?: number; lengthSeconds?: number };
  sleepTimerSeconds?: number;
  nightLight?: string;
  dayMode?: boolean;
  firmware?: string;
}

const RESPONSE_KEY: Record<PlayerAction['action'], string> = {
  play_card: 'card',
  pause: 'card',
  resume: 'card',
  stop: 'card',
  volume: 'volume',
  night_light: 'ambients',
  sleep_timer: 'sleep-timer',
};

function parseColour(colour: string): { r: number; g: number; b: number } {
  if (colour === 'off') return { r: 0, g: 0, b: 0 };
  const m = /^#?([0-9a-f]{6})$/i.exec(colour.trim());
  if (!m) throw new UserFacingError('bad_colour', `Night light colour must be "off" or like "#ff8800" (got "${colour}").`);
  const n = Number.parseInt(m[1]!, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

/** The MQTT message for one action. */
export function commandFor(deviceId: string, a: PlayerAction): PlayerMessage {
  switch (a.action) {
    case 'play_card':
      return {
        topic: topic(deviceId, 'command/card/start'),
        payload: { uri: `https://yoto.io/${a.cardId}`, ...(a.chapterKey ? { chapterKey: a.chapterKey } : {}), ...(a.trackKey ? { trackKey: a.trackKey } : {}) },
      };
    case 'pause':
    case 'resume':
    case 'stop':
      return { topic: topic(deviceId, `command/card/${a.action}`), payload: {} };
    case 'volume':
      if (!Number.isInteger(a.percent) || a.percent < 0 || a.percent > 100) throw new UserFacingError('bad_volume', 'Volume is a whole percentage from 0 to 100.');
      return { topic: topic(deviceId, 'command/volume/set'), payload: { volume: a.percent } };
    case 'night_light':
      return { topic: topic(deviceId, 'command/ambients/set'), payload: parseColour(a.colour) };
    case 'sleep_timer':
      if (!Number.isFinite(a.minutes) || a.minutes < 0 || a.minutes > 600) throw new UserFacingError('bad_timer', 'Sleep timer is 0 (off) to 600 minutes.');
      return { topic: topic(deviceId, 'command/sleep-timer/set'), payload: { seconds: Math.round(a.minutes * 60) } };
  }
}

// ---------- alarms ----------

const DAY_NAMES = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Day = (typeof DAY_NAMES)[number];

export interface Alarm {
  days: Day[];
  /** "HH:MM", 24-hour. */
  time: string;
  cardId?: string;
  volume?: number;
  enabled: boolean;
}

/**
 * Yoto stores each alarm as one string: "days,HHMM,cardId,,,volume,enabled",
 * days being seven 0/1 flags from Monday (Yoto's own example).
 */
export function parseAlarm(raw: string): Alarm | undefined {
  const parts = raw.split(',');
  if (parts.length < 7 || !/^[01]{7}$/.test(parts[0]!) || !/^\d{4}$/.test(parts[1]!)) return undefined;
  const days = DAY_NAMES.filter((_, i) => parts[0]![i] === '1');
  return {
    days,
    time: `${parts[1]!.slice(0, 2)}:${parts[1]!.slice(2)}`,
    ...(parts[2] ? { cardId: parts[2] } : {}),
    ...(parts[5] ? { volume: Number(parts[5]) } : {}),
    enabled: parts[6] !== '0',
  };
}

export function formatAlarm(alarm: Alarm): string {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(alarm.time)) throw new UserFacingError('bad_alarm', `Alarm time must be "HH:MM" in 24-hour time (got "${alarm.time}").`);
  if (alarm.days.length === 0) throw new UserFacingError('bad_alarm', 'An alarm needs at least one day.');
  const volume = alarm.volume ?? 5;
  if (!Number.isInteger(volume) || volume < 1 || volume > 8) {
    throw new UserFacingError('bad_alarm', 'Alarm volume is 1 to 8 (Yoto keeps alarms gentle; louder is refused).');
  }
  const flags = DAY_NAMES.map(d => (alarm.days.includes(d) ? '1' : '0')).join('');
  return `${flags},${alarm.time.replace(':', '')},${alarm.cardId ?? ''},,,${volume},${alarm.enabled ? 1 : 0}`;
}

export interface SettingsChange {
  nightLightDay?: string;
  nightLightNight?: string;
  dayStarts?: string;
  nightStarts?: string;
  maxVolumeDay?: number;
  maxVolumeNight?: number;
  addAlarm?: Alarm;
  removeAlarm?: number;
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Applies a change to the latest settings, keeping every field it does not touch. */
export function applySettings(config: DeviceConfig, change: SettingsChange): DeviceConfig {
  const next: DeviceConfig = structuredClone(config);
  const colour = (c: string) => {
    if (c === 'off') return '#000000';
    if (!/^#?[0-9a-f]{6}$/i.test(c)) throw new UserFacingError('bad_colour', `Colours look like "#ff8800" (got "${c}").`);
    return c.startsWith('#') ? c.toLowerCase() : `#${c.toLowerCase()}`;
  };
  const time = (t: string, what: string) => {
    if (!HHMM.test(t)) throw new UserFacingError('bad_time', `${what} must be "HH:MM" in 24-hour time (got "${t}").`);
    return t;
  };
  const level = (n: number, what: string) => {
    if (!Number.isInteger(n) || n < 1 || n > 16) throw new UserFacingError('bad_volume', `${what} is a level from 1 to 16, like the player's volume steps.`);
    return String(n);
  };
  if (change.nightLightDay !== undefined) next.ambientColour = colour(change.nightLightDay);
  if (change.nightLightNight !== undefined) next.nightAmbientColour = colour(change.nightLightNight);
  if (change.dayStarts !== undefined) next.dayTime = time(change.dayStarts, 'Day start');
  if (change.nightStarts !== undefined) next.nightTime = time(change.nightStarts, 'Night start');
  if (change.maxVolumeDay !== undefined) next.maxVolumeLimit = level(change.maxVolumeDay, 'Day volume limit');
  if (change.maxVolumeNight !== undefined) next.nightMaxVolumeLimit = level(change.maxVolumeNight, 'Night volume limit');
  const alarms = [...(Array.isArray(config.alarms) ? config.alarms : [])];
  if (change.removeAlarm !== undefined) {
    if (!alarms[change.removeAlarm - 1]) throw new UserFacingError('bad_alarm', `There is no alarm ${change.removeAlarm}.`);
    alarms.splice(change.removeAlarm - 1, 1);
  }
  if (change.addAlarm) {
    if (alarms.length >= 10) throw new UserFacingError('bad_alarm', 'That player already has 10 alarms; remove one first.');
    alarms.push(formatAlarm(change.addAlarm));
  }
  if (change.addAlarm || change.removeAlarm !== undefined) next.alarms = alarms;
  return next;
}

/** A readable view of the settings this server can change. */
export function describeSettings(config: DeviceConfig) {
  return {
    nightLight: { day: config.ambientColour, night: config.nightAmbientColour },
    dayStarts: config.dayTime,
    nightStarts: config.nightTime,
    maxVolume: { day: config.maxVolumeLimit, night: config.nightMaxVolumeLimit },
    alarms: (Array.isArray(config.alarms) ? config.alarms : []).map((raw, i) => ({ number: i + 1, ...(parseAlarm(String(raw)) ?? { raw }) })),
  };
}

/**
 * Lists players, reads status, sends commands and changes settings. Every
 * settings change re-reads the latest settings first and keeps a backup.
 */
export class PlayerService {
  private readonly mutex = new KeyedMutex();

  constructor(
    private readonly client: YotoClient,
    private readonly link: PlayerLink,
    private readonly store: Store,
    private readonly accountId = 'default',
  ) {}

  list(): Promise<Device[]> {
    return this.client.listDevices();
  }

  async find(player: string): Promise<Device> {
    const devices = await this.list();
    const wanted = player.trim().toLowerCase();
    const match = devices.find(d => d.deviceId === player) ?? devices.find(d => d.name.toLowerCase() === wanted);
    if (!match) {
      const names = devices.map(d => `"${d.name}"`).join(', ') || 'none';
      throw new UserFacingError('player_not_found', `No player called "${player}". The family's players: ${names}.`);
    }
    return match;
  }

  async status(device: Device): Promise<PlayerStatus> {
    if (device.online === false) throw new UserFacingError('player_offline', `"${device.name}" is offline.`, 'It needs to be switched on and on wifi.');
    const id = device.deviceId;
    const messages = await this.link.exchange(id, {
      listen: [topic(id, 'data/status'), topic(id, 'data/events')],
      send: [
        { topic: topic(id, 'command/status/request'), payload: '' },
        { topic: topic(id, 'command/events/request'), payload: '' },
      ],
      done: got => got.some(m => m.topic.endsWith('data/status')) && got.some(m => m.topic.endsWith('data/events')),
      timeoutMs: 8_000,
    });
    const status = (messages.find(m => m.topic.endsWith('data/status'))?.payload as { status?: Record<string, unknown> } | undefined)?.status ?? {};
    const events = (messages.findLast(m => m.topic.endsWith('data/events'))?.payload as Record<string, unknown> | undefined) ?? {};
    if (!messages.length) throw new UserFacingError('player_silent', `"${device.name}" did not answer.`, 'It may be asleep or off wifi. Try again in a minute.');
    const num = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' && v !== '' && !Number.isNaN(Number(v)) ? Number(v) : undefined);
    return {
      ...(num(status.batteryLevel) !== undefined ? { battery: num(status.batteryLevel)! } : {}),
      ...(status.charging !== undefined ? { charging: Boolean(status.charging) } : {}),
      ...(num(events.volume ?? status.volume) !== undefined ? { volume: num(events.volume ?? status.volume)! } : {}),
      ...(events.playbackStatus
        ? {
            playing: {
              status: String(events.playbackStatus),
              ...(events.cardId ? { cardId: String(events.cardId) } : {}),
              ...(events.trackTitle ? { track: String(events.trackTitle) } : {}),
              ...(events.chapterTitle ? { chapter: String(events.chapterTitle) } : {}),
              ...(num(events.position) !== undefined ? { positionSeconds: num(events.position)! } : {}),
              ...(num(events.trackLength) !== undefined ? { lengthSeconds: num(events.trackLength)! } : {}),
            },
          }
        : {}),
      ...(events.sleepTimerActive ? { sleepTimerSeconds: num(events.sleepTimerSeconds) ?? 0 } : {}),
      ...(status.nightlightMode !== undefined ? { nightLight: String(status.nightlightMode) } : {}),
      ...(status.day !== undefined ? { dayMode: Boolean(status.day) } : {}),
      ...(status.fwVersion ? { firmware: String(status.fwVersion) } : {}),
    };
  }

  /** Sends one command and waits for the player's OK. */
  async command(device: Device, action: PlayerAction): Promise<'ok' | 'sent'> {
    if (device.online === false) throw new UserFacingError('player_offline', `"${device.name}" is offline, so it cannot be controlled right now.`);
    const id = device.deviceId;
    const key = RESPONSE_KEY[action.action];
    const messages = await this.link.exchange(id, {
      listen: [topic(id, 'response')],
      send: [commandFor(id, action)],
      done: got => got.some(m => (m.payload as { status?: Record<string, unknown> } | undefined)?.status?.[key] !== undefined),
      timeoutMs: 8_000,
    });
    const answer = messages.map(m => (m.payload as { status?: Record<string, unknown> } | undefined)?.status?.[key]).find(v => v !== undefined);
    if (answer === 'FAIL') throw new UserFacingError('player_refused', `"${device.name}" could not do that.`, 'For a card, check it is in the family library and the player is online.');
    return answer === 'OK' ? 'ok' : 'sent';
  }

  async settings(device: Device): Promise<DeviceConfig> {
    return this.client.getDeviceConfig(device.deviceId);
  }

  async changeSettings(device: Device, change: SettingsChange): Promise<{ config: DeviceConfig; backupKey: string }> {
    return this.mutex.run(device.deviceId, async () => {
      const current = await this.client.getDeviceConfig(device.deviceId);
      const next = applySettings(current, change);
      const backupKey = `accounts/${this.accountId}/player-backups/${device.deviceId}/${new Date().toISOString().replace(/[:.]/g, '-')}`;
      await this.store.set(backupKey, { deviceId: device.deviceId, name: device.name, config: current });
      await this.client.updateDeviceConfig(device.deviceId, next);
      return { config: next, backupKey };
    });
  }
}
