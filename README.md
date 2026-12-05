# @ex-operato/bridge-kit

Runtime for self-updating bridge agents: small Bun programs that run in Docker on a home network, reach devices or services the cloud can't, and sync with an API built on [api-kit](https://github.com/chrismpettyjohn/api-kit)'s `BridgeModule`.

bridge-kit handles the parts every bridge has in common. Your agent only writes the tick.

```sh
bun add @ex-operato/bridge-kit
```

```ts
import {startAgent} from '@ex-operato/bridge-kit';

const agent = await startAgent({name: 'Garage bridge', version: 1});

await agent.run(async () => {
  const devices = await scan();
  const result = await agent.sync<{interval: number}>({hostname: agent.hostname, version: 1, devices});
  return result?.interval ?? 30_000; // ms until the next tick
});
```

## What `startAgent` does

1. **Config** reads `API_URL` and `BRIDGE_TOKEN` (exiting if either is missing), plus optional `BRIDGE_HOSTNAME` and `LOCALHOST_ALIAS`. Inside Docker, `LOCALHOST_ALIAS=host.docker.internal` rewrites `localhost` URLs so a dev API on the host is reachable; use `agent.reachable(url)` on URLs the API hands back.
2. **Self-update** when `BRIDGE_AUTO_UPDATE=1`: the process becomes a supervisor that runs the agent as a child. When a sync response advertises a different `x-bridge-version`, the child exits, the supervisor downloads `${API_URL}/bridge/<agentFile>` over its own file and restarts it. A new version that exits within two minutes is rolled back and skipped. The container never restarts.
3. **Sync** POSTs to `/bridge/sync` with the bearer token. A 401 (token deleted in Settings) is logged once and resolves to `null`, so the agent idles until it is reinstalled.
4. **Run loop** logs a startup line and calls your tick forever, sleeping for the milliseconds it returns. A thrown error is logged and retried after `errorWaitMs` (default 10s). `agent.wake()` cuts a sleep short, e.g. when a push event arrives.

The agent is served as a single file, so bundle it (`Bun.build` with `target: 'bun'`, or api-kit's `bundledAgent`).

## Building blocks

Everything `startAgent` uses is exported on its own: `loadAgentConfig`, `localhostRewriter`, `env`, `list`, `createSyncClient`, `request`/`HttpError`, `superviseIfEnabled`, `updateChecker`, `versionOf`, `createSleeper`, `log`, `errorMessage`.

## License

MIT
