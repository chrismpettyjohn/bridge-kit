import {hostname} from 'node:os';

type Source = Record<string, string | undefined>;

/** Reads an environment variable, treating blank values as unset. */
export const env = (name: string, source: Source = process.env): string | undefined => source[name]?.trim() || undefined;

/** Splits a comma-separated value, dropping blanks. */
export const list = (value?: string): string[] =>
  (value ?? '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);

/**
 * Inside Docker, `localhost` is the container itself. When `alias` is set (usually `host.docker.internal`),
 * the returned function rewrites `localhost`/`127.0.0.1` URLs to point at the host instead.
 */
export function localhostRewriter(alias?: string): (url: string) => string {
  if (!alias) return url => url;
  return url => url.replace(/^((?:https?|wss?):\/\/)(localhost|127\.0\.0\.1)(?=[:/]|$)/i, `$1${alias}`);
}

export interface AgentConfig {
  /** API base URL without a trailing slash, already rewritten with {@link AgentConfig.reachable}. */
  apiUrl: string;
  token: string;
  hostname: string;
  /** Rewrites a localhost URL handed out by the API so this container can reach it. */
  reachable: (url: string) => string;
}

/**
 * Reads the settings every bridge is installed with: `API_URL`, `BRIDGE_TOKEN`, and optionally
 * `BRIDGE_HOSTNAME` and `LOCALHOST_ALIAS`. Throws if a required one is missing.
 */
export function loadAgentConfig(source: Source = process.env): AgentConfig {
  const reachable = localhostRewriter(env('LOCALHOST_ALIAS', source));
  const apiUrl = env('API_URL', source);
  const token = env('BRIDGE_TOKEN', source);
  if (!apiUrl || !token) throw new Error('API_URL and BRIDGE_TOKEN are required');
  return {
    apiUrl: reachable(apiUrl.replace(/\/+$/, '')),
    token,
    hostname: env('BRIDGE_HOSTNAME', source) ?? hostname(),
    reachable,
  };
}
