import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { describe, expect, it } from 'vitest';

import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { buildServer } from '../src/mcp/server.js';
import type { PlayerLink, PlayerMessage } from '../src/players/link.js';
import { applySettings, commandFor, formatAlarm, parseAlarm } from '../src/players/players.js';
import { makeTestApp } from './fakes.js';

/** A stand-in player: records what was sent and answers like a real one. */
function fakePlayer(answer: 'OK' | 'FAIL' | 'silent' = 'OK') {
  const sent: PlayerMessage[] = [];
  const link: PlayerLink = {
    async exchange(deviceId, { send, done }) {
      sent.push(...send);
      const replies: PlayerMessage[] = [];
      for (const m of send) {
        if (answer === 'silent') continue;
        if (m.topic.endsWith('status/request')) replies.push({ topic: `device/${deviceId}/data/status`, payload: { status: { batteryLevel: 81, charging: true, volume: 40, fwVersion: 'v2.17', day: false, nightlightMode: '0x330000' } } });
        else if (m.topic.endsWith('events/request')) replies.push({ topic: `device/${deviceId}/data/events`, payload: { playbackStatus: 'playing', cardId: 'c0001', trackTitle: 'Hello Whales', volume: 40, sleepTimerActive: true, sleepTimerSeconds: 600 } });
        else {
          const key = m.topic.includes('/card/') ? 'card' : m.topic.includes('/volume/') ? 'volume' : m.topic.includes('/ambients/') ? 'ambients' : 'sleep-timer';
          replies.push({ topic: `device/${deviceId}/response`, payload: { status: { [key]: answer, req_body: JSON.stringify(m.payload) } } });
        }
        if (done(replies)) break;
      }
      return replies;
    },
  };
  return { link, sent };
}

describe('player commands and settings', () => {
  it('builds the documented MQTT messages', () => {
    expect(commandFor('abc123', { action: 'volume', percent: 30 })).toEqual({ topic: 'device/abc123/command/volume/set', payload: { volume: 30 } });
    expect(commandFor('abc123', { action: 'night_light', colour: '#ff8800' }).payload).toEqual({ r: 255, g: 136, b: 0 });
    expect(commandFor('abc123', { action: 'night_light', colour: 'off' }).payload).toEqual({ r: 0, g: 0, b: 0 });
    expect(commandFor('abc123', { action: 'sleep_timer', minutes: 20 }).payload).toEqual({ seconds: 1200 });
    expect(commandFor('abc123', { action: 'pause' }).topic).toBe('device/abc123/command/card/pause');
    expect(commandFor('abc123', { action: 'play_card', cardId: 'aBcD3', chapterKey: '02', trackKey: '01' }).payload).toEqual({ uri: 'https://yoto.io/aBcD3', chapterKey: '02', trackKey: '01' });
    expect(() => commandFor('abc123', { action: 'volume', percent: 101 })).toThrow(/0 to 100/);
    expect(() => commandFor('../x', { action: 'pause' })).toThrow(/not a player ID/);
  });

  it('reads and writes Yoto\'s alarm format, keeping alarms gentle', () => {
    const alarm = { days: ['mon', 'fri'] as ('mon' | 'fri')[], time: '07:15', cardId: 'aBcD3', volume: 4, enabled: true };
    expect(formatAlarm(alarm)).toBe('1000100,0715,aBcD3,,,4,1');
    expect(parseAlarm('1000100,0715,aBcD3,,,4,1')).toEqual(alarm);
    expect(parseAlarm('garbage')).toBeUndefined();
    expect(() => formatAlarm({ ...alarm, volume: 12 })).toThrow(/1 to 8/);
    expect(() => formatAlarm({ ...alarm, time: '7:15' })).toThrow(/HH:MM/);
  });

  it('changes only what was asked and keeps everything else', () => {
    const config = { alarms: ['0000011,0730,c0001,,,5,1'], ambientColour: '#ff0000', clockFace: 'digital-sun', mystery: { keep: true } };
    const next = applySettings(config, { nightLightNight: '#001133', maxVolumeNight: 6, removeAlarm: 1, addAlarm: { days: ['sat'], time: '08:00', enabled: true } });
    expect(next).toMatchObject({ ambientColour: '#ff0000', nightAmbientColour: '#001133', nightMaxVolumeLimit: '6', clockFace: 'digital-sun', mystery: { keep: true } });
    expect(next.alarms).toEqual(['0000010,0800,,,,5,1']);
    expect(config.alarms).toHaveLength(1); // input untouched
    expect(() => applySettings(config, { maxVolumeDay: 20 })).toThrow(/1 to 16/);
    expect(() => applySettings(config, { removeAlarm: 3 })).toThrow(/no alarm 3/);
  });
});

async function connect(playerControl: boolean, answer: 'OK' | 'FAIL' | 'silent' = 'OK') {
  const { app: base, fake } = await makeTestApp({ playerControl });
  const player = fakePlayer(answer);
  const app = createApp(base.config, { store: base.store, fetch: fake.fetch as typeof fetch, emojiSource: base.emojiSource, playerLink: player.link });
  const client = new Client({ name: 't', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await buildServer(app).connect(b);
  await client.connect(a);
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: args });
    return { text: ((r.content as { text: string }[])[0]!).text, isError: r.isError };
  };
  return { client, call, fake, sent: player.sent, app };
}

describe('player tools', () => {
  it('are off unless the parent turns player control on, and then ask for the extra permissions', async () => {
    const off = await connect(false);
    expect((await off.client.listTools()).tools.map(t => t.name)).not.toContain('control_player');
    expect(loadConfig({}).scopes).not.toContain('family:devices:control');
    expect(loadConfig({ YOTO_PLAYER_CONTROL: 'true' }).scopes).toEqual(expect.arrayContaining(['family:devices:view', 'family:devices:control', 'family:devices:manage']));

    const on = await connect(true);
    await on.app.store.set('accounts/default/tokens', { accessToken: 'a', refreshToken: 'r', expiresAt: Date.now() + 3_600_000, obtainedAt: Date.now(), scope: 'user:content:view user:content:manage offline_access' });
    const names = (await on.client.listTools()).tools.map(t => t.name);
    expect(names).toEqual(expect.arrayContaining(['list_players', 'player_status', 'control_player', 'player_settings', 'change_player_settings']));
    expect((await on.call('account_status', {})).text).toMatch(/did not grant: family:devices:view/);
  });

  it('lists players and reads what one is doing', async () => {
    const { call } = await connect(true);
    expect((await call('list_players', {})).text).toMatch(/2 player/);
    expect((await call('player_status', { player: 'bedroom' })).text.split('\n')[0]).toBe('"Bedroom" is playing "Hello Whales", volume 40%, battery 81% (charging), sleep timer 10:00 left.');
    expect((await call('player_status', { player: 'Kitchen' })).text).toMatch(/offline/);
    expect((await call('player_status', { player: 'Attic' })).text).toMatch(/No player called "Attic".*"Bedroom", "Kitchen"/);
  });

  it('only controls a player after the parent confirms, and sends exactly the command', async () => {
    const { call, sent, fake } = await connect(true);
    const cardId = fake.addCard('Bedtime', ['One', 'Two']);
    const first = await call('control_player', { player: 'Bedroom', action: 'play_card', card_id: cardId, track: 2 });
    expect(first.text).toMatch(/Confirmation needed.*start playing "Bedtime"/s);
    expect(sent).toEqual([]);
    const done = await call('control_player', { player: 'Bedroom', action: 'play_card', card_id: cardId, track: 2, confirm: true });
    expect(done.text).toMatch(/Done: "Bedroom" will start playing "Bedtime"/);
    expect(sent).toEqual([{ topic: 'device/dev0000000001/command/card/start', payload: { uri: `https://yoto.io/${cardId}`, chapterKey: '02', trackKey: '01' } }]);
    expect((await call('control_player', { player: 'Kitchen', action: 'pause', confirm: true })).text).toMatch(/offline/);
  });

  it('reports when the player refuses or does not answer', async () => {
    expect((await (await connect(true, 'FAIL')).call('control_player', { player: 'Bedroom', action: 'volume', volume_percent: 20, confirm: true })).text).toMatch(/could not do that/);
    expect((await (await connect(true, 'silent')).call('control_player', { player: 'Bedroom', action: 'stop', confirm: true })).text).toMatch(/did not confirm/);
  });

  it('changes settings safely: confirmation, latest settings kept, backup saved', async () => {
    const { call, fake, app } = await connect(true);
    expect((await call('player_settings', { player: 'Bedroom' })).text).toMatch(/Settings of "Bedroom"/);
    const ask = await call('change_player_settings', { player: 'Bedroom', night_light_night: '#001133', add_alarm: { days: ['mon', 'tue'], time: '07:00', volume: 4 } });
    expect(ask.text).toMatch(/Confirmation needed/);
    const done = await call('change_player_settings', { player: 'Bedroom', night_light_night: '#001133', add_alarm: { days: ['mon', 'tue'], time: '07:00', volume: 4 }, confirm: true });
    expect(done.text).toMatch(/Updated "Bedroom"/);
    expect(fake.deviceConfigs.get('dev0000000001')).toMatchObject({
      nightAmbientColour: '#001133',
      clockFace: 'digital-sun',
      locale: 'en',
      alarms: ['0000011,0730,c0001,,,5,1', '1100000,0700,,,,4,1'],
    });
    expect(await app.store.list('accounts/default/player-backups/dev0000000001')).toHaveLength(1);
  });
});
