/**
 * The one HTTP client the store adapters share: a timeout, retries on 429 and
 * 5xx that honour `Retry-After` (and RevenueCat's `backoff_ms`), and a
 * concurrency cap. Errors carry the method, URL and the console's response
 * body — never a request header, so a token can't reach the output.
 */
import { ZodError } from "zod";

export interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  /** JSON body; sent with `Content-Type: application/json`. */
  json?: unknown;
  /** Raw body (a screenshot upload), sent as-is. */
  body?: Uint8Array<ArrayBuffer>;
  headers?: Record<string, string>;
  /** Retries after the first attempt, on 429 / 5xx / transport errors. */
  retries?: number;
  timeoutMs?: number;
}

export class HttpError extends Error {
  constructor(
    readonly method: string,
    readonly url: string,
    readonly status: number,
    readonly body: string
  ) {
    super(`${method} ${redactUrl(url)} → ${status}: ${body.slice(0, 2000)}`);
    this.name = "HttpError";
  }
}

/** Query strings never carry secrets here, but keep only the path and the filter keys, to be safe. */
function redactUrl(url: string): string {
  const u = new URL(url);
  return `${u.origin}${u.pathname}${u.search ? `?${[...u.searchParams.keys()].join("&")}` : ""}`;
}

/** One readable line for any failure; a Zod error names the first few fields that didn't match. */
export function describeError(err: unknown): string {
  if (err instanceof ZodError) {
    const first = err.issues.slice(0, 3).map((i) => `${i.path.join(".")}: ${i.message}`);
    return `unexpected response shape (${first.join("; ")}${err.issues.length > 3 ? "; …" : ""})`;
  }
  return err instanceof Error ? err.message : String(err);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * How long to wait before retrying: `Retry-After` (seconds or an HTTP date),
 * then a JSON `backoff_ms` (RevenueCat), else exponential from 1 s, capped at 60 s.
 */
export function retryDelayMs(attempt: number, retryAfter: string | null, body: string): number {
  const cap = 60_000;
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) return Math.min(cap, Math.max(0, seconds * 1000));
    const at = Date.parse(retryAfter);
    if (Number.isFinite(at)) return Math.min(cap, Math.max(0, at - Date.now()));
  }
  const backoff = /"backoff_ms"\s*:\s*(\d+)/.exec(body)?.[1];
  if (backoff) return Math.min(cap, Number(backoff));
  return Math.min(cap, 1000 * 2 ** attempt);
}

function isRetryable(status: number) {
  return status === 429 || status >= 500;
}

/** A fetch that retries the transient failures and throws `HttpError` on the rest. */
export async function request(url: string, opts: RequestOptions = {}): Promise<Response> {
  const { method = "GET", json, body, headers = {}, retries = 4, timeoutMs = 30_000 } = opts;
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers: json === undefined ? headers : { "Content-Type": "application/json", ...headers },
        body: json === undefined ? body : JSON.stringify(json),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if (attempt >= retries) {
        const reason = err instanceof Error ? err.message : String(err);
        throw new HttpError(method, url, 0, `network error: ${reason}`);
      }
      await sleep(retryDelayMs(attempt, null, ""));
      continue;
    }
    if (res.ok) return res;
    const text = await res.text();
    if (isRetryable(res.status) && attempt < retries) {
      await sleep(retryDelayMs(attempt, res.headers.get("retry-after"), text));
      continue;
    }
    throw new HttpError(method, url, res.status, text);
  }
}

/** `request`, then the JSON body (null on 204). */
export async function requestJson(url: string, opts: RequestOptions = {}): Promise<unknown> {
  const res = await request(url, opts);
  if (res.status === 204) return null;
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

/** Run `fn` over `items` with at most `concurrency` in flight; results keep input order. */
export async function mapLimit<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  // One iterator shared by every worker: each takes the next unclaimed item.
  const queue = items.entries();
  async function worker() {
    for (const [i, item] of queue) results[i] = await fn(item, i);
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}
