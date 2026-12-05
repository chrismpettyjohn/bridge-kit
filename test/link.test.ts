import mqtt from 'mqtt';
import {createServer, type Server} from 'node:http';
import {afterAll, beforeAll, expect, test} from 'bun:test';
import {createBridgeLink, type BridgeLink} from '../src/link.js';
import {BridgeMessageRejected, createBridgeBroker, type BridgeBroker} from '../src/server.js';

interface Bridge {
  id: string;
  hostname?: string;
}

const TOKENS: Record<string, string> = {'token-a': 'a', 'token-b': 'b'};
const received: {bridge: string; channel: string; payload: unknown}[] = [];
const ready: string[] = [];
const gone: string[] = [];
let server: Server;
let broker: BridgeBroker;
let url: string;
const links: BridgeLink[] = [];
const quiet = () => {};

const until = async (check: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await Bun.sleep(10);
  }
};

const link = (token: string, onBridgeVersion?: (v: string | null) => void) => {
  const l = createBridgeLink({url, token, hello: {hostname: 'box', version: 3}, log: quiet, onBridgeVersion});
  links.push(l);
  return l;
};

const raw = (token: string) =>
  mqtt.connectAsync(url, {forceNativeWebSocket: true, username: '{}', password: token, reconnectPeriod: 0, connectTimeout: 3000});

beforeAll(async () => {
  broker = await createBridgeBroker<Bridge>({
    authenticate: async (token, hello) => (TOKENS[token] ? {id: TOKENS[token]!, hostname: hello.hostname} : null),
    onMessage: (bridge, channel, payload) => {
      if (channel === 'bad') throw new BridgeMessageRejected('nope');
      received.push({bridge: bridge.id, channel, payload});
    },
    onReady: bridge => void ready.push(bridge.id),
    onDisconnect: bridge => void gone.push(bridge.id),
    agentVersion: async () => 'v123',
    log: quiet,
  });
  server = createServer((_req, res) => res.end('ok'));
  server.on('upgrade', (req, socket, head) => (req.url === broker.path ? broker.handleUpgrade(req, socket, head) : socket.destroy()));
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  url = `ws://127.0.0.1:${(server.address() as {port: number}).port}/mqtt`;
});

afterAll(async () => {
  await Promise.all(links.map(l => l.close()));
  await broker.close();
  server.close();
});

test('a bridge connects, gets the agent version, and both sides see it ready', async () => {
  let version: string | null = null;
  const a = link('token-a', v => (version = v));
  const clientReady = new Promise<void>(r => a.onReady(r));
  await clientReady;
  await until(() => ready.includes('a'));
  await until(() => version !== null);
  expect(version as string | null).toBe('v123');
  expect(broker.isConnected('a')).toBe(true);
  expect(a.connected).toBe(true);
});

test('publish reaches onMessage with the bridge and resolves after it is handled', async () => {
  const a = links[0]!;
  expect(await a.publish('state', {on: true})).toBe(true);
  expect(received.at(-1)).toEqual({bridge: 'a', channel: 'state', payload: {on: true}});
});

test('a rejected message is acknowledged and dropped', async () => {
  const before = received.length;
  expect(await links[0]!.publish('bad', {})).toBe(true);
  expect(received.length).toBe(before);
  expect(links[0]!.connected).toBe(true);
});

test('send reaches only the addressed bridge', async () => {
  const a = links[0]!;
  const b = link('token-b');
  await until(() => b.connected);
  const gotA: unknown[] = [];
  const gotB: unknown[] = [];
  a.on('commands', p => void gotA.push(p));
  b.on('commands', p => void gotB.push(p));
  expect(await broker.send('b', 'commands', [1, 2])).toBe(true);
  await until(() => gotB.length === 1);
  await Bun.sleep(50);
  expect(gotB).toEqual([[1, 2]]);
  expect(gotA).toEqual([]);
  expect(await broker.send('nobody', 'commands', [])).toBe(false);
});

test('a bad token is refused and reported', async () => {
  const bad = link('token-x');
  await until(() => bad.tokenRejected);
  expect(bad.connected).toBe(false);
  expect(await bad.publish('state', {})).toBe(false);
});

test('a bridge cannot subscribe outside its own down topics', async () => {
  const c = await raw('token-a');
  for (const topic of ['#', 'bridges/b/down/#', 'bridges/+/down/#', '$SYS/#', 'up/#']) {
    const granted = await c.subscribeAsync(topic, {qos: 1}).then(
      ([g]) => g?.qos,
      () => 128,
    );
    expect(granted).toBe(128);
  }
  await c.endAsync();
});

test('a bridge cannot publish to another bridge', async () => {
  const b = links[1]!;
  const got: unknown[] = [];
  b.on('commands', p => void got.push(p));
  const c = await raw('token-a');
  const closed = new Promise<void>(r => c.on('close', () => r()));
  c.publish('bridges/b/down/commands', JSON.stringify('evil'), {qos: 1});
  await closed;
  await Bun.sleep(50);
  expect(got).toEqual([]);
});

test('wills are refused', async () => {
  const attempt = mqtt.connectAsync(url, {
    forceNativeWebSocket: true,
    username: '{}',
    password: 'token-a',
    reconnectPeriod: 0,
    connectTimeout: 2000,
    will: {topic: 'up/state', payload: Buffer.from('{}'), qos: 0, retain: false},
  });
  await expect(attempt).rejects.toBeDefined();
});

test('disconnect closes the bridge and reports it gone', async () => {
  broker.disconnect('b');
  await until(() => gone.includes('b'));
  expect(broker.isConnected('b')).toBe(false);
});
