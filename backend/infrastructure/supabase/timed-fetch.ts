import { Agent } from "undici";

// Requests slower than this are written to the server log, so we speed up what is really slow.
export const SLOW_REQUEST_MS = 800;

/**
 * What a log line may say about a Supabase request: the table, function or auth step, never
 * query values (emails, ids) or file names. "/rest/v1/users?email=eq.x" → "rest users".
 */
export function supabaseStep(url: string) {
  const parts = new URL(url).pathname.split("/").filter(Boolean);
  const [service, , kind, name] = parts;
  if (service === "rest") return kind === "rpc" ? `rpc ${name || "?"}` : `rest ${kind || "?"}`;
  if (service === "auth") return `auth ${kind || "?"}`;
  if (service === "storage") {
    // Bucket names are safe to log; the object path after them may hold user ids and file names.
    const action = ["sign", "public", "authenticated", "list", "move", "copy", "upload"].includes(name || "") ? name : "";
    return ["storage", kind || "?", action, action ? parts[4] : name].filter(Boolean).join(" ").slice(0, 60);
  }
  return service || "?";
}

/**
 * Connections to Supabase stay open for a minute between requests (Node's default is 4 seconds).
 * The database is far away, and a new connection costs about 0.3 s before the query even starts.
 */
export const KEEP_ALIVE_MS = 60_000;
/**
 * A new connection normally takes 0.1–0.2 s (TCP and TLS). Some attempts hang: 312 times in two weeks of December
 * a request waited the whole 10 s and failed. After 3 s the attempt is given up and tried again (see `retryable`).
 */
export const CONNECT_TIMEOUT_MS = 3_000;
export const supabaseAgent = new Agent({ keepAliveTimeout: KEEP_ALIVE_MS, keepAliveMaxTimeout: 10 * 60_000, connect: { timeout: CONNECT_TIMEOUT_MS } });

function causeCode(error: unknown) {
  return error instanceof Error && error.cause && typeof error.cause === "object" && "code" in error.cause ? String(error.cause.code) : undefined;
}

/**
 * Whether a failed request may simply be sent again. A connection that never opened carried nothing, so any request
 * may be repeated. A connection that broke during the request may have delivered it, so only reads are repeated.
 * A body that is a stream has been used up and cannot be sent twice.
 */
export function retryable(error: unknown, requestMethod: string, body: unknown) {
  const method = requestMethod.toUpperCase();
  if (typeof ReadableStream !== "undefined" && body instanceof ReadableStream) return false;
  const code = causeCode(error);
  if (code === "UND_ERR_CONNECT_TIMEOUT" || code === "ECONNREFUSED") return true;
  return (method === "GET" || method === "HEAD") && (code === "ECONNRESET" || code === "UND_ERR_SOCKET");
}

/**
 * The database's reason without the visitor's value: `invalid input syntax for type uuid: "abc"`
 * becomes `…: "…"`. The row details (`Key (email)=(…)`) are never logged at all.
 */
export function databaseReason(message: unknown) {
  return String(message || "").replace(/:\s*"[\s\S]*$/, ': "…"').slice(0, 200);
}

/** Supabase's own error for a failed table or function call, so a 500 can be traced to its cause. */
function logFailedResponse(response: Response, step: string, method: string) {
  if (response.status < 400 || !/^(rest|rpc) /.test(step) || typeof response.clone !== "function") return;
  void response.clone().json().then((body: { code?: unknown; message?: unknown }) => {
    // "No rows" for a single-row read is an ordinary answer, not a failure.
    if (body?.code === "PGRST116") return;
    console.warn("Supabase request failed", { step, method, status: response.status, code: String(body?.code || ""), reason: databaseReason(body?.message) });
  }).catch(() => undefined);
}

/**
 * How long one request to the database may take. The slowest normal query takes under 4 s; without a limit a request
 * hung for 10–80 s during the 2 December outage, and the person saw a spinner instead of an error.
 */
export const DATABASE_TIMEOUT_MS = 20_000;
/** Files (photos, PDFs) go through Storage and may take longer on a slow connection. */
export const STORAGE_TIMEOUT_MS = 120_000;

/** The limit for one request: Storage gets the longer one. */
export function requestTimeout(url: string, timeoutMs: number, storageTimeoutMs = timeoutMs) {
  return new URL(url).pathname.startsWith("/storage/") ? storageTimeoutMs : timeoutMs;
}

/**
 * supabase-js repeats a failed table read up to three more times (after 1, 2 and 4 s), even after our 20 s limit ran
 * out. On top of the one retry in `timedFetch` that made up to 8 calls and over a minute of waiting for one read, the
 * extra load landing exactly when the database is in trouble. Only our retry stays. supabase-js 2.109 has no option for
 * this, so the setting is put on its table client directly; tests/timed-fetch.test.cjs checks it on the real library.
 */
export function withOneRetryLayer<Client extends object>(client: Client): Client {
  const rest = (client as { rest?: { retry?: boolean } }).rest;
  if (rest) rest.retry = false;
  return client;
}

/** fetch for the Supabase clients: kept-alive connections, optional timeout, log lines for slow and failed requests. */
export function timedFetch(timeoutMs?: number, storageTimeoutMs?: number): typeof fetch {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const limit = timeoutMs ? requestTimeout(url, timeoutMs, storageTimeoutMs) : 0;
    const signal = limit ? (init?.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(limit)]) : AbortSignal.timeout(limit)) : init?.signal;
    const method = init?.method || "GET";
    const started = performance.now();
    let status = 0;
    // `dispatcher` is Node's (undici) extension of fetch: it picks the connection pool.
    const send = () => fetch(input, { ...init, signal, dispatcher: supabaseAgent } as RequestInit);
    try {
      let response: Response;
      try {
        response = await send();
      } catch (error) {
        if (signal?.aborted || !retryable(error, method, init?.body)) throw error;
        console.warn("Supabase request retried", { step: supabaseStep(url), method, cause: causeCode(error) });
        response = await send();
      }
      status = response.status;
      logFailedResponse(response, supabaseStep(url), method);
      return response;
    } catch (error) {
      const cause = causeCode(error);
      console.warn("Supabase request failed", { step: supabaseStep(url), method, error: error instanceof Error ? error.name : "Error", ...(cause ? { cause } : {}) });
      throw error;
    } finally {
      const ms = Math.round(performance.now() - started);
      if (ms >= SLOW_REQUEST_MS) console.warn("Slow Supabase request", { step: supabaseStep(url), method, status, ms });
    }
  };
}
