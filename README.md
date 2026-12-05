# @ex-operato/bridge-kit

Runtime for self-updating bridge agents, and the MQTT broker they talk to: small Bun programs that run in Docker on a home network, reach devices or services the cloud can't, and sync with an API built on [api-kit](https://github.com/chrismpettyjohn/api-kit)'s `BridgeModule`.

bridge-kit handles the parts every bridge has in common. Your agent only writes the tick.

```sh
bun add @ex-operato/bridge-kit
```

```ts
import {startAgent} from '@ex-operato/bridge-kit';

const agent = await startAgent({name: 'Garage bridge', version: 1});

agent.on<{open: boolean}>('door', async ({open}) => setDoor(open)); // the API pushes this the moment it changes
agent.onReady(() => agent.publish('devices', current)); // every (re)connect: send what the API needs to catch up

await agent.run(async () => {
  const devices = await scan();
  if (changed(devices)) await agent.publish('devices', devices); // resolves true once the API has handled it
  return 30_000; // ms until the next scan
});
```

## What `startAgent` does

1. **Config** reads `API_URL` and `BRIDGE_TOKEN` (exiting if either is missing), plus optional `BRIDGE_HOSTNAME`, `LOCALHOST_ALIAS` and `MQTT_URL`. Inside Docker, `LOCALHOST_ALIAS=host.docker.internal` rewrites `localhost` URLs so a dev API on the host is reachable; use `agent.reachable(url)` on URLs the API hands back.
2. **Live link** connects over MQTT-over-WebSocket to `<API_URL>/mqtt` (or `MQTT_URL`) with the bridge token, and reconnects by itself. `publish(channel, payload)` goes to the API and resolves `true` once the API has handled it, or `false` at once while disconnected (nothing is queued). `on(channel, handler)` receives what the API sends. `onReady` runs after every (re)connect. A refused token is logged once; the agent keeps retrying every minute until it is reinstalled.
3. **Self-update** when `BRIDGE_AUTO_UPDATE=1`: the process becomes a supervisor that runs the agent as a child. When the API advertises a different agent version over the link, the child exits, the supervisor downloads `${API_URL}/bridge/<agentFile>` over its own file and restarts it. A new version that exits within two minutes is rolled back and skipped. The container never restarts.
4. **Run loop** logs a startup line and calls your tick forever, sleeping for the milliseconds it returns. A thrown error is logged and retried after `errorWaitMs` (default 10s). `agent.wake()` cuts a sleep short, e.g. when the API pushes a command.

The agent is served as a single file, so bundle it (`Bun.build` with `target: 'bun'`, or api-kit's `bundledAgent`).

## The broker: `@ex-operato/bridge-kit/server`

`createBridgeBroker` is the other end: an MQTT broker served over WebSocket on an existing HTTP server (api-kit's `BridgeModule` mounts it at `/mqtt`). A bridge can only publish to its own `up/<channel>`, which is handed to `onMessage` and never forwarded, and only subscribe to its own `down/#`. Topics are rewritten under `bridges/<id>/` on the server, so a bridge never knows or sees another bridge. Wildcards, `$SYS`, wills and retained messages are refused.

```ts
import {createBridgeBroker, BridgeMessageRejected} from '@ex-operato/bridge-kit/server';

const broker = await createBridgeBroker({
  authenticate: (token, hello) => bridges.byToken(token), // null refuses the connection
  onMessage: async (bridge, channel, payload) => {...}, // one at a time per bridge; throw BridgeMessageRejected to drop
  onReady: bridge => broker.send(bridge.id, 'config', configFor(bridge)),
  agentVersion: () => agent.version(),
});
server.on('upgrade', (req, socket, head) => req.url === broker.path && broker.handleUpgrade(req, socket, head));
await broker.send(bridgeId, 'commands', [...]); // false if the bridge isn't connected
```

## Building blocks

Everything `startAgent` uses is exported on its own: `loadAgentConfig`, `localhostRewriter`, `env`, `list`, `createBridgeLink`, `mqttUrl`, `createSyncClient` (the older HTTP sync), `request`/`HttpError`, `superviseIfEnabled`, `updateChecker`, `versionOf`, `createSleeper`, `log`, `errorMessage`.

## License

MIT
