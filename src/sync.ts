import type {Log} from './log.js';
import {HttpError, request} from './http.js';

/** Header the API sets on sync responses with the version of the agent it currently serves. */
export const BRIDGE_VERSION_HEADER = 'x-bridge-version';

export const TOKEN_REJECTED_MESSAGE = 'Bridge token was rejected. It may have been removed in Settings. Reinstall with a new token.';

export interface SyncClientOptions {
  apiUrl: string;
  token: string;
  log: Log;
  /** Called after each successful sync with the agent version the API advertises (or null). */
  onBridgeVersion?: (version: string | null) => void;
  /** Default `/bridge/sync`. */
  path?: string;
}

/** POSTs `body` to the sync endpoint; resolves to null while the API rejects the token. */
export type SyncFn = <TResult, TBody = unknown>(body: TBody) => Promise<TResult | null>;

export interface SyncClient {
  sync: SyncFn;
  /** True after a 401 until the next successful sync. */
  readonly tokenRejected: boolean;
}

/**
 * The bridge's one call home. A 401 means the token was deleted in Settings: it is logged once and
 * reported as null rather than thrown, so the agent keeps running quietly until it is reinstalled.
 */
export function createSyncClient(options: SyncClientOptions): SyncClient {
  const url = `${options.apiUrl}${options.path ?? '/bridge/sync'}`;
  let rejected = false;
  const sync: SyncFn = async <TResult, TBody>(body: TBody) => {
    let result: TResult;
    try {
      result = await request<TResult>(
        'Sync',
        url,
        {
          method: 'POST',
          headers: {authorization: `Bearer ${options.token}`, 'content-type': 'application/json'},
          body: JSON.stringify(body),
        },
        res => res.ok && options.onBridgeVersion?.(res.headers.get(BRIDGE_VERSION_HEADER)),
      );
    } catch (e) {
      if (e instanceof HttpError && e.status === 401) {
        if (!rejected) options.log(TOKEN_REJECTED_MESSAGE);
        rejected = true;
        return null;
      }
      throw e;
    }
    rejected = false;
    return result;
  };
  return {
    sync,
    get tokenRejected() {
      return rejected;
    },
  };
}
