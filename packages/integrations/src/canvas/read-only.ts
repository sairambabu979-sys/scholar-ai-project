/**
 * Read-only enforcement for Canvas (plan v2 §3).
 *
 * The owner's personal access token carries their full Canvas permissions, including
 * submitting work. Scholar AI therefore enforces read-only in its own transport: every request
 * is checked here, before any network I/O, and anything that is not a `GET` to an allowlisted
 * endpoint on the configured origin is refused. `LiveCanvasClient` cannot be built without it.
 */
import { ProviderError } from "../errors.ts";
import type { FetchLike } from "../http.ts";

/** The only Canvas endpoints Scholar AI reads. */
export const CANVAS_READ_ENDPOINTS: readonly RegExp[] = [
  /^\/api\/v1\/users\/self$/,
  /^\/api\/v1\/courses$/,
  /^\/api\/v1\/courses\/\d{1,20}\/assignments$/,
  /^\/api\/v1\/courses\/\d{1,20}\/pages$/,
  /^\/api\/v1\/calendar_events$/,
];

/** Query parameters that change server state or behaviour; never sent. */
const FORBIDDEN_PARAMS = new Set(["_method", "access_token"]);
const FORBIDDEN_INCLUDES = new Set(["read_status"]);

export function assertReadOnlyCanvasRequest(
  url: string,
  init: RequestInit | undefined,
  origin: string,
): void {
  const method = (init?.method ?? "GET").toUpperCase();
  if (method !== "GET") throw new ProviderError("fatal", "canvas_write_refused");
  if (init?.body !== undefined && init.body !== null)
    throw new ProviderError("fatal", "canvas_write_refused");
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new ProviderError("fatal", "canvas_invalid_url");
  }
  if (u.origin !== origin || u.protocol !== "https:" || u.username || u.password)
    throw new ProviderError("fatal", "canvas_foreign_url_refused");
  if (!CANVAS_READ_ENDPOINTS.some((re) => re.test(u.pathname)))
    throw new ProviderError("fatal", "canvas_endpoint_not_allowed");
  for (const key of u.searchParams.keys()) {
    if (FORBIDDEN_PARAMS.has(key.toLowerCase()))
      throw new ProviderError("fatal", "canvas_parameter_refused");
  }
  for (const value of u.searchParams.getAll("include[]")) {
    if (FORBIDDEN_INCLUDES.has(value))
      throw new ProviderError("fatal", "canvas_read_status_refused");
  }
}

/** Wrap a transport so only allowlisted `GET`s to `origin` ever reach it. */
export function createReadOnlyCanvasFetch(inner: FetchLike, origin: string): FetchLike {
  return async (url, init) => {
    assertReadOnlyCanvasRequest(url, init, origin);
    return inner(url, { ...init, method: "GET", redirect: "error" });
  };
}
