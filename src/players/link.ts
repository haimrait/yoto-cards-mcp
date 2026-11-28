import mqtt from 'mqtt';

import { UserFacingError } from '../util/errors.js';
import { log } from '../util/log.js';

/**
 * Live commands and status travel over MQTT to Yoto's broker, signed in with
 * the family's own Yoto token (Yoto's documented player connection). Each
 * call opens a short connection, does its work and closes it; nothing stays
 * connected in the background.
 */
export interface PlayerMessage {
  topic: string;
  payload: unknown;
}

export interface PlayerLink {
  /**
   * Subscribes to `listen` topics, publishes `send`, and collects messages
   * until `done` says enough arrived or `timeoutMs` passes.
   */
  exchange(
    deviceId: string,
    opts: { send: PlayerMessage[]; listen: string[]; done: (received: PlayerMessage[]) => boolean; timeoutMs: number },
  ): Promise<PlayerMessage[]>;
}

const BROKER = 'wss://aqrphjqbp3u2z-ats.iot.eu-west-2.amazonaws.com/mqtt';
const AUTHORIZER = 'PublicJWTAuthorizer';

export function topic(deviceId: string, path: string): string {
  if (!/^[A-Za-z0-9]{6,64}$/.test(deviceId)) throw new UserFacingError('bad_player', `"${deviceId}" is not a player ID. Use list_players.`);
  return `device/${deviceId}/${path}`;
}

export function mqttLink(getToken: () => Promise<string>): PlayerLink {
  return {
    async exchange(deviceId, { send, listen, done, timeoutMs }) {
      const token = await getToken();
      const client = mqtt.connect(BROKER, {
        username: `${deviceId}?x-amz-customauthorizer-name=${AUTHORIZER}`,
        password: token,
        clientId: `YCMCP${deviceId}${Math.random().toString(36).slice(2, 8)}`,
        keepalive: 60,
        reconnectPeriod: 0,
        connectTimeout: 10_000,
        protocolVersion: 4,
        protocol: 'wss',
        port: 443,
        // As in Yoto's own example connection.
        ALPNProtocols: ['x-amzn-mqtt-ca'],
      });
      const received: PlayerMessage[] = [];
      try {
        return await new Promise<PlayerMessage[]>((resolve, reject) => {
          const timer = setTimeout(() => resolve(received), timeoutMs);
          client.on('error', error => {
            clearTimeout(timer);
            reject(new UserFacingError('player_unreachable', `Could not reach the player service: ${error.message}`, 'Check that the player is online, then try again.'));
          });
          client.on('message', (t, buffer) => {
            let payload: unknown = buffer.toString('utf8');
            try {
              payload = JSON.parse(String(payload));
            } catch {
              /* leave as text */
            }
            received.push({ topic: t, payload });
            if (done(received)) {
              clearTimeout(timer);
              resolve(received);
            }
          });
          client.on('connect', () => {
            client.subscribe(listen, { qos: 0 }, error => {
              if (error) {
                clearTimeout(timer);
                reject(new UserFacingError('player_unreachable', `Could not listen to the player: ${error.message}`));
                return;
              }
              for (const message of send) {
                const body = typeof message.payload === 'string' ? message.payload : JSON.stringify(message.payload);
                client.publish(message.topic, body, { qos: 1 }, err => {
                  if (err) log.warn('player publish failed', { topic: message.topic, error: err.message });
                });
              }
            });
          });
        });
      } finally {
        client.end(true);
      }
    },
  };
}
