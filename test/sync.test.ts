import {afterAll, beforeEach, describe, expect, test} from 'bun:test';
import {HttpError, request} from '../src/http.js';
import {createSyncClient, TOKEN_REJECTED_MESSAGE} from '../src/sync.js';

let reply: () => Response = () => Response.json({});
let seen: {auth: string | null; body: unknown}[] = [];
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    seen.push({auth: req.headers.get('authorization'), body: req.method === 'POST' ? await req.json() : null});
    return reply();
  },
});
const apiUrl = `http://localhost:${server.port}`;
afterAll(() => server.stop(true));
beforeEach(() => {
  seen = [];
  reply = () => Response.json({});
});

describe('request', () => {
  test('parses JSON and tolerates empty or non-JSON bodies', async () => {
    reply = () => Response.json({a: 1});
    expect(await request('X', apiUrl)).toEqual({a: 1});
    reply = () => new Response('');
    expect(await request('X', apiUrl)).toEqual({});
    reply = () => new Response('not json');
    expect(await request('X', apiUrl)).toEqual({});
  });

  test('throws HttpError with the status and label', async () => {
    reply = () => new Response('nope', {status: 503});
    const err = (await request('Thing', apiUrl).catch(e => e)) as HttpError;
    expect(err).toBeInstanceOf(HttpError);
    expect(err.status).toBe(503);
    expect(err.message).toBe('Thing failed: HTTP 503 nope');
  });
});

describe('createSyncClient', () => {
  test('posts the body with the bearer token and reports the advertised version', async () => {
    const versions: (string | null)[] = [];
    reply = () => Response.json({ok: true}, {headers: {'x-bridge-version': 'abc123'}});
    const client = createSyncClient({apiUrl, token: 'tok', log: () => {}, onBridgeVersion: v => versions.push(v)});
    expect(await client.sync<{ok: boolean}>({hello: 1})).toEqual({ok: true});
    expect(seen).toEqual([{auth: 'Bearer tok', body: {hello: 1}}]);
    expect(versions).toEqual(['abc123']);
  });

  test('a 401 resolves to null and is logged once until a sync succeeds', async () => {
    const logs: string[] = [];
    const client = createSyncClient({apiUrl, token: 'tok', log: m => logs.push(m)});
    reply = () => new Response('', {status: 401});
    expect(await client.sync({})).toBeNull();
    expect(await client.sync({})).toBeNull();
    expect(client.tokenRejected).toBe(true);
    expect(logs).toEqual([TOKEN_REJECTED_MESSAGE]);

    reply = () => Response.json({});
    await client.sync({});
    expect(client.tokenRejected).toBe(false);
  });

  test('other failures throw and skip the version callback', async () => {
    const versions: (string | null)[] = [];
    reply = () => new Response('boom', {status: 500, headers: {'x-bridge-version': 'abc123'}});
    const client = createSyncClient({apiUrl, token: 'tok', log: () => {}, onBridgeVersion: v => versions.push(v)});
    await expect(client.sync({})).rejects.toThrow('Sync failed: HTTP 500 boom');
    expect(versions).toEqual([]);
  });
});
