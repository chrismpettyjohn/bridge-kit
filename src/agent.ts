import {mqttUrl} from './protocol.js';
import {createSleeper} from './sleeper.js';
import {createBridgeLink, type BridgeLink} from './link.js';
import {loadAgentConfig, type AgentConfig} from './env.js';
import {errorMessage, log as defaultLog, type Log} from './log.js';
import {superviseIfEnabled, updateChecker} from './self-update.js';

export interface AgentOptions {
  /** Shown in the startup line, e.g. `Snake bridge`. */
  name: string;
  /** The agent's protocol version, shown in the startup line and sent to the API on connect. */
  version: number;
  /** File name the API serves the agent at, under `/bridge/`. Default `agent.js`. */
  agentFile?: string;
  log?: Log;
}

export interface RunOptions {
  /** Wait after a tick that threw. Default 10 seconds. */
  errorWaitMs?: number;
}

export interface Agent extends AgentConfig, Omit<BridgeLink, 'close'> {
  log: Log;
  /** The MQTT URL the agent connects to: `MQTT_URL`, or `API_URL` with `/mqtt`. */
  mqttUrl: string;
  sleep(ms: number): Promise<void>;
  /** Cuts the current wait short so the next tick runs now. */
  wake(): void;
  /** Logs the startup line, then runs `tick` forever, sleeping for the milliseconds it returns. */
  run(tick: () => Promise<number>, options?: RunOptions): Promise<never>;
}

/**
 * Boots a bridge agent: reads its config (exiting if it is incomplete), becomes the self-update
 * supervisor when auto-update is on, and connects to the API's broker.
 */
export async function startAgent(options: AgentOptions): Promise<Agent> {
  const log = options.log ?? defaultLog;
  let config: AgentConfig;
  try {
    config = loadAgentConfig();
  } catch (e) {
    console.error(errorMessage(e));
    process.exit(1);
  }

  await superviseIfEnabled({agentUrl: `${config.apiUrl}/bridge/${options.agentFile ?? 'agent.js'}`, log});
  const onBridgeVersion = await updateChecker(log);
  const url = config.reachable(process.env.MQTT_URL?.trim() || mqttUrl(config.apiUrl));
  const link = createBridgeLink({url, token: config.token, hello: {hostname: config.hostname, version: options.version}, log, onBridgeVersion});
  const sleeper = createSleeper();

  return {
    ...config,
    log,
    mqttUrl: url,
    publish: link.publish,
    on: link.on,
    onReady: link.onReady,
    get connected() {
      return link.connected;
    },
    get tokenRejected() {
      return link.tokenRejected;
    },
    sleep: sleeper.sleep,
    wake: sleeper.wake,
    async run(tick, {errorWaitMs = 10_000} = {}) {
      log(`${options.name} v${options.version} on ${config.hostname} → ${url}`);
      for (;;) {
        let wait = errorWaitMs;
        try {
          wait = await tick();
        } catch (e) {
          log(errorMessage(e));
        }
        await sleeper.sleep(wait);
      }
    },
  };
}
