import {describe, expect, test} from 'bun:test';
import {hostname} from 'node:os';
import {env, list, loadAgentConfig, localhostRewriter} from '../src/env.js';

describe('env', () => {
  test('treats blank values as unset and trims', () => {
    expect(env('A', {A: '  x '})).toBe('x');
    expect(env('A', {A: '   '})).toBeUndefined();
    expect(env('A', {})).toBeUndefined();
  });

  test('list splits on commas and drops blanks', () => {
    expect(list(' a, b,,c ,')).toEqual(['a', 'b', 'c']);
    expect(list(undefined)).toEqual([]);
  });
});

describe('localhostRewriter', () => {
  const rewrite = localhostRewriter('host.docker.internal');

  test('rewrites localhost and 127.0.0.1', () => {
    expect(rewrite('http://localhost:3000/x')).toBe('http://host.docker.internal:3000/x');
    expect(rewrite('https://127.0.0.1/x')).toBe('https://host.docker.internal/x');
    expect(rewrite('http://LOCALHOST')).toBe('http://host.docker.internal');
  });

  test('leaves other hosts alone', () => {
    expect(rewrite('http://localhost.example.com')).toBe('http://localhost.example.com');
    expect(rewrite('https://api.example.com')).toBe('https://api.example.com');
  });

  test('is the identity without an alias', () => {
    expect(localhostRewriter()('http://localhost:3000')).toBe('http://localhost:3000');
  });
});

describe('loadAgentConfig', () => {
  test('requires API_URL and BRIDGE_TOKEN', () => {
    expect(() => loadAgentConfig({API_URL: 'http://x'})).toThrow('API_URL and BRIDGE_TOKEN are required');
    expect(() => loadAgentConfig({BRIDGE_TOKEN: 't'})).toThrow();
  });

  test('normalizes the API URL and defaults the hostname', () => {
    const c = loadAgentConfig({API_URL: 'http://localhost:3000/', BRIDGE_TOKEN: 't', LOCALHOST_ALIAS: 'host.docker.internal'});
    expect(c.apiUrl).toBe('http://host.docker.internal:3000');
    expect(c.token).toBe('t');
    expect(c.hostname).toBe(hostname());
    expect(c.reachable('http://127.0.0.1:9/hook')).toBe('http://host.docker.internal:9/hook');
  });

  test('BRIDGE_HOSTNAME overrides the hostname', () => {
    expect(loadAgentConfig({API_URL: 'http://x', BRIDGE_TOKEN: 't', BRIDGE_HOSTNAME: 'garage'}).hostname).toBe('garage');
  });
});
