import {Aedes, type Client} from 'aedes';
import {WebSocketServer} from 'ws';
import type {Duplex} from 'node:stream';
import type {IncomingMessage} from 'node:http';
import {webSocketStream} from './ws-stream.js';
import {CHANNEL_PATTERN, DOWN, MQTT_PATH, topicFor, UP, VERSION_CHANNEL, type BridgeHello} from './protocol.js';

export {MQTT_PATH, type BridgeHello} from './protocol.js';

const DEFAULT_MAX_MESSAGE_BYTES = 1024 * 1024;
const DEFAULT_VERSION_CHECK_MS = 5 * 60_000;

/** Thrown from `onMessage` for a message that should be dropped rather than retried (bad payload). */
export class BridgeMessageRejected extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BridgeMessageRejected';
  }
}

export interface BridgeBrokerOptions<B extends {id: string}> {
  /** Looks up a bridge by the token it connected with; null refuses the connection. */
  authenticate(token: string, hello: BridgeHello): Promise<B | null>;
  /**
   * A message the bridge published to `up/<channel>`. Calls for one bridge run one at a time, in order.
   * The bridge's publish succeeds once this resolves. Throw {@link BridgeMessageRejected} to drop the
   * message; any other error disconnects the bridge, which resends it after reconnecting.
   */
  onMessage(bridge: B, channel: string, payload: unknown): Promise<void> | void;
  /** The bridge connected and subscribed: it can receive messages now. Send it what it needs to catch up. */
  onReady?(bridge: B): Promise<void> | void;
  /** The bridge's last connection closed. */
  onDisconnect?(bridge: B): void;
  /** The agent version the API serves; sent on connect and whenever it changes. */
  agentVersion?(): Promise<string>;
  /** How often to check {@link agentVersion} for changes. Default 5 minutes. */
  versionCheckMs?: number;
  /** Largest WebSocket message accepted. Default 1 MiB. */
  maxMessageBytes?: number;
  log?(message: string): void;
}

export interface BridgeBroker {
  /** Path the broker answers on: {@link MQTT_PATH}. */
  readonly path: string;
  /** Hand it an HTTP upgrade request for {@link MQTT_PATH}. */
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void;
  /** Sends to every connection of a bridge. Resolves false when it isn't connected. */
  send(bridgeId: string, channel: string, payload: unknown): Promise<boolean>;
  isConnected(bridgeId: string): boolean;
  connectedIds(): string[];
  /** Closes the bridge's connections, e.g. after its token was revoked. */
  disconnect(bridgeId: string): void;
  close(): Promise<void>;
}

interface Session<B> {
  bridge: B;
  queue: Promise<void>;
}

const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

function parseHello(username: string | undefined): BridgeHello {
  try {
    const raw = JSON.parse(username ?? '{}') as Record<string, unknown>;
    return {
      hostname: typeof raw.hostname === 'string' ? raw.hostname.slice(0, 120) : undefined,
      version: Number.isInteger(raw.version) ? (raw.version as number) : undefined,
    };
  } catch {
    return {};
  }
}

const authError = (returnCode: 4 | 5) => Object.assign(new Error(returnCode === 4 ? 'Bad token' : 'Not authorized'), {returnCode});

/**
 * An MQTT broker for bridges, served over WebSocket on an existing HTTP server. A bridge can publish only
 * to its own `up/<channel>` (delivered to {@link BridgeBrokerOptions.onMessage}, never to other clients)
 * and subscribe only to its own `down/#`. Nothing else, no wildcards, no `$SYS`, no wills, no retained
 * messages. Bun and Node.
 */
export async function createBridgeBroker<B extends {id: string}>(options: BridgeBrokerOptions<B>): Promise<BridgeBroker> {
  const log = options.log ?? (() => {});
  const maxMessageBytes = options.maxMessageBytes ?? DEFAULT_MAX_MESSAGE_BYTES;
  const sessions = new Map<Client, Session<B>>();
  const byBridge = new Map<string, Set<Client>>();

  const broker = await Aedes.createBroker({
    heartbeatInterval: 24 * 60 * 60_000,
    preConnect(_client, packet, done) {
      done(null, !packet.will);
    },
    authenticate(client, username, password, done) {
      const token = password?.toString();
      if (!token) return done(authError(4), false);
      options.authenticate(token, parseHello(username)).then(
        bridge => {
          if (!bridge) return done(authError(5), false);
          sessions.set(client, {bridge, queue: Promise.resolve()});
          let set = byBridge.get(bridge.id);
          if (!set) byBridge.set(bridge.id, (set = new Set()));
          set.add(client);
          done(null, true);
        },
        e => {
          log(`Bridge authentication failed: ${errorMessage(e)}`);
          done(authError(5), false);
        },
      );
    },
    authorizePublish(client, packet, done) {
      if (!client) return done(null);
      const session = sessions.get(client);
      const [direction, channel, ...rest] = packet.topic.split('/');
      if (!session || direction !== UP || !channel || rest.length || !CHANNEL_PATTERN.test(channel) || packet.retain) {
        return done(new Error('Not allowed'));
      }
      packet.topic = topicFor(session.bridge.id, UP, channel);
      const payload = packet.payload;
      session.queue = session.queue.then(async () => {
        let body: unknown;
        try {
          body = JSON.parse(payload.toString());
        } catch {
          log(`Bridge ${session.bridge.id} sent invalid JSON on ${channel}; dropped`);
          return done(null);
        }
        try {
          await options.onMessage(session.bridge, channel, body);
          done(null);
        } catch (e) {
          if (e instanceof BridgeMessageRejected) {
            log(`Bridge ${session.bridge.id} ${channel} rejected: ${e.message}`);
            return done(null);
          }
          log(`Bridge ${session.bridge.id} ${channel} failed: ${errorMessage(e)}`);
          done(e instanceof Error ? e : new Error(errorMessage(e)));
        }
      });
    },
    authorizeSubscribe(client, sub, done) {
      const session = sessions.get(client);
      if (!session || sub.topic !== `${DOWN}/#`) return done(null, null);
      done(null, {...sub, topic: topicFor(session.bridge.id, DOWN, '#')});
    },
    authorizeForward(client, packet) {
      const session = sessions.get(client);
      return session && packet.topic.startsWith(`bridges/${session.bridge.id}/${DOWN}/`) ? packet : null;
    },
  });

  broker.on('subscribe', (subs, client) => {
    const session = sessions.get(client);
    // Aedes reports the topics as the client sent them, before authorizeSubscribe rewrote them.
    if (!session || !subs.some(s => s.topic === `${DOWN}/#` && (s.qos as number) !== 128)) return;
    void (async () => {
      try {
        if (options.agentVersion) await sendTo(session.bridge.id, VERSION_CHANNEL, (lastVersion = await options.agentVersion()));
        await options.onReady?.(session.bridge);
      } catch (e) {
        log(`Bridge ${session.bridge.id} ready handler failed: ${errorMessage(e)}`);
      }
    })();
  });

  broker.on('clientDisconnect', client => {
    const session = sessions.get(client);
    sessions.delete(client);
    if (!session) return;
    const set = byBridge.get(session.bridge.id);
    set?.delete(client);
    if (set?.size) return;
    byBridge.delete(session.bridge.id);
    options.onDisconnect?.(session.bridge);
  });
  broker.on('clientError', (client, e) => log(`Bridge ${sessions.get(client)?.bridge.id ?? client.id}: ${e.message}`));
  broker.on('connectionError', (_client, e) => log(`Bridge connection: ${e.message}`));

  function sendTo(bridgeId: string, channel: string, payload: unknown): Promise<boolean> {
    if (!byBridge.get(bridgeId)?.size) return Promise.resolve(false);
    return new Promise((resolve, reject) =>
      broker.publish(
        {cmd: 'publish', topic: topicFor(bridgeId, DOWN, channel), payload: Buffer.from(JSON.stringify(payload)), qos: 1, retain: false, dup: false},
        err => (err ? reject(err) : resolve(true)),
      ),
    );
  }

  let lastVersion: string | undefined;
  const versionTimer = options.agentVersion
    ? setInterval(async () => {
        try {
          const version = await options.agentVersion!();
          if (version === lastVersion) return;
          lastVersion = version;
          for (const id of byBridge.keys()) await sendTo(id, VERSION_CHANNEL, version);
        } catch (e) {
          log(`Agent version check failed: ${errorMessage(e)}`);
        }
      }, options.versionCheckMs ?? DEFAULT_VERSION_CHECK_MS)
    : undefined;
  versionTimer?.unref?.();

  const wss = new WebSocketServer({noServer: true, maxPayload: maxMessageBytes});

  return {
    path: MQTT_PATH,
    handleUpgrade(req, socket, head) {
      wss.handleUpgrade(req, socket, head, ws => broker.handle(webSocketStream(ws, maxMessageBytes) as never, req));
    },
    send: sendTo,
    isConnected: id => !!byBridge.get(id)?.size,
    connectedIds: () => [...byBridge.keys()],
    disconnect(bridgeId) {
      for (const client of byBridge.get(bridgeId) ?? []) client.close();
    },
    async close() {
      clearInterval(versionTimer);
      for (const client of sessions.keys()) client.close();
      await new Promise<void>(resolve => broker.close(() => resolve()));
      wss.close();
    },
  };
}
