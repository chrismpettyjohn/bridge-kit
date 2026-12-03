import {afterAll, describe, expect, test} from 'bun:test';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {versionOf} from '../src/self-update.js';

// Each fixture is a whole agent: it calls the supervisor, then (as the worker) checks LATEST against itself.
const KIT = join(import.meta.dir, '../src/index.ts');
// `code: 'stop'` plays `docker stop`: the worker signals the supervisor and keeps running until it is killed.
const agent = (tag: string, code: number | 'stop') => `import {superviseIfEnabled, updateChecker} from ${JSON.stringify(KIT)};
const log = (m: string) => console.log(m);
await superviseIfEnabled({agentUrl: process.env.AGENT_URL!, log});
(await updateChecker(log))(process.env.LATEST ?? null);
console.log('ran ${tag}');
${code === 'stop' ? 'process.kill(process.ppid, "SIGTERM");\nawait Bun.sleep(60_000);' : `process.exit(${code});`}
`;

let served = '';
const server = Bun.serve({port: 0, fetch: () => new Response(served)});
const dirs: string[] = [];
afterAll(() => {
  server.stop(true);
  for (const d of dirs) rmSync(d, {recursive: true, force: true});
});

async function supervise(next: string) {
  const dir = mkdtempSync(join(tmpdir(), 'bridge-kit-'));
  dirs.push(dir);
  const file = join(dir, 'agent.ts');
  const current = agent('v1', 0);
  await Bun.write(file, current);
  served = next;
  const proc = Bun.spawn([process.execPath, file], {
    env: {...process.env, BRIDGE_AUTO_UPDATE: '1', BRIDGE_WORKER: '', AGENT_URL: `http://localhost:${server.port}/agent.ts`, LATEST: versionOf(next)},
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [code, out] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
  return {code, out, current, file};
}

describe('self-update supervisor', () => {
  test('replaces the agent and runs the new version', async () => {
    const next = agent('v2', 'stop');
    const {out, current, file} = await supervise(next);
    expect(out).toContain(`Bridge ${versionOf(next)} is available (running ${versionOf(current)}); updating`);
    expect(out).toContain(`Bridge updated to ${versionOf(next)}`);
    expect(out).toContain('ran v2');
    expect(out).not.toContain('rolled back');
    expect(readFileSync(file, 'utf8')).toBe(next);
    expect(readFileSync(`${file}.prev`, 'utf8')).toBe(current);
  }, 20_000);

  test('rolls back a version that crashes right away and does not retry it', async () => {
    const next = agent('v2-broken', 1);
    const {code, out, current, file} = await supervise(next);
    expect(out).toContain('ran v2-broken');
    expect(out).toContain(`Bridge ${versionOf(next)} exited with code 1 right after updating; rolled back`);
    expect(out.trim().endsWith('ran v1')).toBe(true);
    expect(code).toBe(0);
    expect(readFileSync(file, 'utf8')).toBe(current);
  }, 20_000);
});

describe('versionOf', () => {
  test('is a 12-character sha256 prefix', () => {
    expect(versionOf('hello')).toBe('2cf24dba5fb0');
  });
});
