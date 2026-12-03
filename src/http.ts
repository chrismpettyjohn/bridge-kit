export const REQUEST_TIMEOUT_MS = 15_000;

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

/**
 * `fetch` with a timeout that parses the JSON body. A non-2xx response throws {@link HttpError} whose
 * message starts with `label`; an empty or non-JSON body resolves to `{}`. Pass `init.signal` to
 * override the default timeout.
 */
export async function request<T>(label: string, url: string, init: RequestInit = {}, onResponse?: (res: Response) => void): Promise<T> {
  const res = await fetch(url, {...init, signal: init.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS)});
  onResponse?.(res);
  const text = await res.text();
  if (!res.ok) throw new HttpError(res.status, `${label} failed: HTTP ${res.status} ${text.slice(0, 300)}`.trim());
  try {
    return (text ? JSON.parse(text) : {}) as T;
  } catch {
    return {} as T;
  }
}
