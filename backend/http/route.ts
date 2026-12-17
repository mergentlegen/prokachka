import { failure } from "@/backend/http/api-response";
import { RequestBodyError } from "@/backend/http/request-body";
import { ServiceUnavailableError } from "@/backend/http/service-unavailable";

export const UNEXPECTED_ERROR_MESSAGE = "Что-то пошло не так. Попробуйте ещё раз.";

// Postgres and libraries sometimes quote the values they refused («Key (email)=(…) already exists»). The journal keeps
// the reason, not people's data: e-mails, phone-like numbers and long texts in quotes are hidden.
function scrub(text: string) {
  return text
    .replace(/[^\s@()"'<>]+@[^\s@()"'<>]+\.[^\s@()"'<>]+/g, "[почта]")
    .replace(/\+?\d[\d\s()-]{8,}\d/g, "[номер]")
    .replace(/=\((.{40,}?)\)/g, "=([…])")
    .slice(0, 500);
}

/**
 * The address without what a visitor put in it: invitation links, ids and file names become «…», the route's own words
 * stay. "/api/invitations/Ab3…" → "/api/invitations/…". Every folder name under app/api is lowercase words and dashes.
 */
export function routeShape(pathname: string) {
  return pathname.split("/").map((part) => (part === "" || (/^[a-z]+(-[a-z]+)*$/.test(part) && part.length <= 30) ? part : "…")).join("/");
}

function describe(error: unknown) {
  if (!(error instanceof Error)) return { name: typeof error, message: scrub(String(error)) };
  const code = "code" in error && (typeof error.code === "string" || typeof error.code === "number") ? String(error.code) : undefined;
  // Only the lines of our own code: where it happened, without the framework's dozens of frames. A message of several
  // lines repeats in the stack before the first «at …» line, so only «at» lines are taken, and they are scrubbed too.
  const where = (error.stack || "").split("\n").map((line) => line.trim()).filter((line) => line.startsWith("at ") && !line.includes("node_modules") && !line.includes("node:")).slice(0, 4).map(scrub);
  return { name: error.name, code, message: scrub(error.message), where };
}

/** The answer when a handler throws: known kinds keep their own text and status, anything else is logged and becomes 500. */
export function unexpectedFailure(request: Request, error: unknown) {
  if (error instanceof ServiceUnavailableError) return failure(error.message, 503);
  if (error instanceof RequestBodyError) return failure(error.message, error.status);
  let path = "";
  try { path = routeShape(new URL(request.url).pathname); } catch { /* A request without a readable address: the method is still logged. */ }
  console.error("API unexpected error", { method: request.method, path, ...describe(error) });
  return Response.json({ ok: false, message: UNEXPECTED_ERROR_MESSAGE }, { status: 500 });
}

/**
 * Every API route goes through this: if the handler throws, the person gets a clear message instead of an empty 500,
 * and the journal gets the reason (tests/api-routes.test.cjs checks that no route is left without it).
 */
export function route<Args extends unknown[]>(handler: (request: Request, ...args: Args) => Response | Promise<Response>) {
  return async function handle(request: Request, ...args: Args): Promise<Response> {
    try {
      return await handler(request, ...args);
    } catch (error) {
      return unexpectedFailure(request, error);
    }
  };
}
