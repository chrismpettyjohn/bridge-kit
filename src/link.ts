import mqtt, {type MqttClient} from 'mqtt';
import {errorMessage, type Log} from './log.js';
import {TOKEN_REJECTED_MESSAGE} from './sync.js';
import {DOWN, UP, VERSION_CHANNEL, type BridgeHello} from './protocol.js';

const RECONNECT_MS = 5_000;
const REJECTED_RECONNECT_MS = 60_000;
const PUBLISH_TIMEOUT_MS = 20_000;
const KEEPALIVE_S = 30;

export interface LinkOptions {
  /** `ws(s)://…/mqtt`, see `mqttUrl`. */
  url: string;
  token: string;
  hello: BridgeHello;
  log: Log;
  /** Called with each agent version the API advertises. */
  onBridgeVersion?: (version: string | null) => void;
}

type Handler = (payload: never) => void | Promise<void>;

/** The bridge's live connection to its API. It reconnects by itself. */
export interface BridgeLink {
  /**
   * Publishes to the API on `channel` and resolves true once the API has handled it. Resolves false at once
   * when not connected (nothing is queued: send what's current again from {@link onReady}). Rejects if the
   * API fails to handle it or doesn't answer in time.
   */
  publish(channel: string, payload: unknown): Promise<boolean>;
  /** Handles messages the API sends on `channel`. One handler per channel. */
  on<T>(channel: string, handler: (payload: T) => void | Promise<void>): void;
  /** Runs on every (re)connection, once the API can reach the bridge. */
  onReady(handler: () => void | Promise<void>): void;
  readonly connected: boolean;
  /** True after the API refused the token, until it accepts it again. */
  readonly tokenRejected: boolean;
  close(): Promise<void>;
}

export function createBridgeLink(options: LinkOptions): BridgeLink {
  const {log} = options;
  const handlers = new Map<string, Handler>();
  const readyHandlers: (() => void | Promise<void>)[] = [];
  let ready = false;
  let rejected = false;
  let lastError = '';

  // Parsed here: given a string, mqtt.js uses Node's deprecated url.parse and warns about it.
  const url = new URL(options.url);
  const secure = url.protocol === 'wss:';
  const client: MqttClient = mqtt.connect({
    protocol: secure ? 'wss' : 'ws',
    hostname: url.hostname,
    port: Number(url.port) || (secure ? 443 : 80),
    path: `${url.pathname}${url.search}`,
    forceNativeWebSocket: true,
    username: JSON.stringify(options.hello),
    password: options.token,
    clean: true,
    keepalive: KEEPALIVE_S,
    reconnectPeriod: RECONNECT_MS,
    connectTimeout: 15_000,
    resubscribe: false,
    queueQoSZero: false,
  });

  client.on('connect', () => {
    if (rejected) log('Bridge token accepted again');
    rejected = false;
    lastError = '';
    client.options.reconnectPeriod = RECONNECT_MS;
    log(`Connected to ${options.url}`);
    client.subscribe(`${DOWN}/#`, {qos: 1}, async err => {
      if (err) {
        log(`Subscribe failed: ${err.message}`);
        return client.end(true, () => client.reconnect());
      }
      ready = true;
      for (const h of readyHandlers) {
        try {
          await h();
        } catch (e) {
          log(errorMessage(e));
        }
      }
    });
  });

  client.on('close', () => {
    if (ready) log('Disconnected; reconnecting');
    ready = false;
  });

  client.on('error', e => {
    const code = (e as {code?: number}).code;
    if (code === 4 || code === 5) {
      if (!rejected) log(TOKEN_REJECTED_MESSAGE);
      rejected = true;
      client.options.reconnectPeriod = REJECTED_RECONNECT_MS;
      return;
    }
    if (e.message !== lastError) log(`Connection error: ${e.message}`);
    lastError = e.message;
  });

  client.on('message', (topic, payload) => {
    const at = topic.indexOf(`/${DOWN}/`);
    const channel = at < 0 ? topic : topic.slice(at + DOWN.length + 2);
    let body: unknown;
    try {
      body = JSON.parse(payload.toString());
    } catch {
      return log(`Ignored a malformed message on ${channel}`);
    }
    if (channel === VERSION_CHANNEL) return options.onBridgeVersion?.(typeof body === 'string' ? body : null);
    const handler = handlers.get(channel);
    if (!handler) return log(`No handler for "${channel}"`);
    void (async () => {
      try {
        await handler(body as never);
      } catch (e) {
        log(errorMessage(e));
      }
    })();
  });

  return {
    async publish(channel, payload) {
      if (!ready) return false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          client.publishAsync(`${UP}/${channel}`, JSON.stringify(payload), {qos: 1}),
          new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`Publish ${channel} timed out`)), PUBLISH_TIMEOUT_MS))),
        ]);
      } finally {
        clearTimeout(timer);
      }
      return true;
    },
    on(channel, handler) {
      handlers.set(channel, handler as Handler);
    },
    onReady(handler) {
      readyHandlers.push(handler);
    },
    get connected() {
      return ready;
    },
    get tokenRejected() {
      return rejected;
    },
    close: () => client.endAsync(),
  };
}
