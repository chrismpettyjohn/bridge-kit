// The wire protocol between a bridge and its API, shared by the agent (`link.ts`) and the broker (`server.ts`).
//
// A bridge connects over MQTT-over-WebSocket to `<API_URL>/mqtt` with its bridge token as the password and
// {@link BridgeHello} as JSON in the username. It publishes to `up/<channel>` and subscribes to `down/#`.
// The broker rewrites both under `bridges/<bridgeId>/`, so a bridge never needs to know its id and can never
// reach another bridge's topics. Payloads are JSON.

/** Path the broker is served at, on the API's own host and port. */
export const MQTT_PATH = '/mqtt';

export const UP = 'up';
export const DOWN = 'down';

/** Server → bridge: the agent version the API currently serves (a string). Handled by bridge-kit itself. */
export const VERSION_CHANNEL = '$version';

/** Channel names: letters, digits, `_` and `-`. `$`-prefixed names are reserved for bridge-kit. */
export const CHANNEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** What a bridge says about itself when it connects. */
export interface BridgeHello {
  hostname?: string;
  version?: number;
}

/** `http(s)://host/base` → `ws(s)://host/base/mqtt`. */
export const mqttUrl = (apiUrl: string): string => `${apiUrl.replace(/\/+$/, '').replace(/^http/i, 'ws')}${MQTT_PATH}`;

export const topicFor = (bridgeId: string, direction: typeof UP | typeof DOWN, channel: string) => `bridges/${bridgeId}/${direction}/${channel}`;
