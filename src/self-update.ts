import {copyFileSync, renameSync} from 'node:fs';
import {env} from './env.js';
import {errorMessage, type Log} from './log.js';

// A bridge updates itself in place: PID 1 stays a small supervisor that runs the agent as a child process.
// When the API advertises a different version, the child exits with UPDATE_EXIT; the supervisor downloads
// the new agent over its own file and starts it again. The container, its restart policy and anything the
// user has wrapped around it never see a stop. A new version that crashes right away is rolled back.

/** Exit code a worker uses to ask its supervisor for an update (EX_TEMPFAIL). */
export const UPDATE_EXIT = 75;
const ROLLBACK_WINDOW_MS = 2 * 60_000;
const RETRY_MS = 15 * 60_000;
const DOWNLOAD_TIMEOUT_MS = 30_000;
const SIGNALS = ['SIGTERM', 'SIGINT', 'SIGHUP'] as const;

/** Auto-update is opt-in: the install scripts set `BRIDGE_AUTO_UPDATE=1`. */
export const autoUpdateEnabled = () => env('BRIDGE_AUTO_UPDATE') === '1';
/** Set by the supervisor on the child it spawns. */
export const isWorker = () => env('BRIDGE_WORKER') === '1';

/** Short content hash, matching the version the API computes for the agent it serves. */
export const versionOf = (bytes: ArrayBuffer | Uint8Array | string): string => new Bun.CryptoHasher('sha256').update(bytes).digest('hex').slice(0, 12);
const fileVersion = async (path: string) => versionOf(await Bun.file(path).arrayBuffer());

export interface SuperviseOptions {
  /** Where to download a new agent from, e.g. `${apiUrl}/bridge/agent.js`. */
  agentUrl: string;
  log: Log;
  /** The agent file to run and replace. Default `Bun.main`. */
  self?: string;
}

/**
 * With auto-update on and not already a worker, becomes the supervisor and never returns.
 * Otherwise returns immediately so the caller carries on as the agent.
 */
export async function superviseIfEnabled(options: SuperviseOptions): Promise<void> {
  if (!autoUpdateEnabled() || isWorker()) return;
  const {agentUrl, log} = options;
  const self = options.self ?? Bun.main;
  let child: ReturnType<typeof Bun.spawn> | undefined;
  let stopping = false;
  for (const sig of SIGNALS)
    process.on(sig, () => {
      stopping = true;
      child?.kill(sig);
    });

  let skip: string | undefined;
  let backoff = false;
  let updatedAt = 0;
  for (;;) {
    child = Bun.spawn([process.execPath, self], {
      env: {...process.env, BRIDGE_WORKER: '1', BRIDGE_SKIP_VERSION: skip ?? '', BRIDGE_UPDATE_BACKOFF: backoff ? '1' : ''},
      stdio: ['inherit', 'inherit', 'inherit'],
    });
    const code = await child.exited;
    if (stopping) process.exit(code);

    if (code !== UPDATE_EXIT) {
      if (Date.now() - updatedAt < ROLLBACK_WINDOW_MS) {
        const bad = await fileVersion(self).catch(() => undefined);
        try {
          renameSync(`${self}.prev`, self);
          log(`Bridge ${bad} exited with code ${code} right after updating; rolled back`);
          skip = bad;
          updatedAt = 0;
          continue;
        } catch {}
      }
      process.exit(code);
    }

    try {
      const res = await fetch(agentUrl, {cache: 'no-store', signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (!bytes.length) throw new Error('empty download');
      await Bun.write(`${self}.next`, bytes);
      copyFileSync(self, `${self}.prev`);
      renameSync(`${self}.next`, self);
      log(`Bridge updated to ${versionOf(bytes)}`);
      updatedAt = Date.now();
      backoff = false;
    } catch (e) {
      log(`Bridge update failed, keeping the current version for now: ${errorMessage(e)}`);
      backoff = true;
    }
  }
}

/**
 * Returns the callback to feed each advertised version into. In a worker, a version that differs from the
 * running file exits with {@link UPDATE_EXIT}, unless it is the one just rolled back or a failed download
 * is still backing off. Outside a worker it does nothing.
 */
export async function updateChecker(log: Log, self: string = Bun.main): Promise<(latest: string | null) => void> {
  if (!autoUpdateEnabled() || !isWorker()) return () => {};
  const current = await fileVersion(self);
  const startedAt = Date.now();
  return latest => {
    if (!latest || latest === current || latest === env('BRIDGE_SKIP_VERSION')) return;
    if (env('BRIDGE_UPDATE_BACKOFF') && Date.now() - startedAt < RETRY_MS) return;
    log(`Bridge ${latest} is available (running ${current}); updating`);
    process.exit(UPDATE_EXIT);
  };
}
