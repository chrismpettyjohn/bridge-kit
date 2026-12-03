import {describe, expect, test} from 'bun:test';
import {createSleeper} from '../src/sleeper.js';

describe('createSleeper', () => {
  test('sleeps for the given time', async () => {
    const s = createSleeper();
    const started = performance.now();
    await s.sleep(30);
    expect(performance.now() - started).toBeGreaterThanOrEqual(25);
  });

  test('wake ends a running sleep early', async () => {
    const s = createSleeper();
    const started = performance.now();
    setTimeout(() => s.wake(), 10);
    await s.sleep(5_000);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  test('a wake before sleeping skips the next sleep only', async () => {
    const s = createSleeper();
    s.wake();
    let started = performance.now();
    await s.sleep(5_000);
    expect(performance.now() - started).toBeLessThan(50);
    started = performance.now();
    await s.sleep(30);
    expect(performance.now() - started).toBeGreaterThanOrEqual(25);
  });
});
