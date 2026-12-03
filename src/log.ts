/** A line logger. Bridges run under Docker, so plain timestamped stdout is all that is needed. */
export type Log = (message: string) => void;

export const log: Log = message => console.log(new Date().toISOString(), message);

export const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));
