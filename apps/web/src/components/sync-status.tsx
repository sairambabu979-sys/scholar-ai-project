import { formatInstant } from "@scholar/domain";

const FRESHNESS_TEXT: Record<string, string> = {
  never: "Not synced yet",
  fresh: "Up to date",
  stale: "Stale — last successful sync is older than expected",
  failing: "Last sync attempt failed — showing last known data",
};

/** Plain-language explanations for safe error codes recorded by the worker. */
const ERROR_HELP: Record<string, string> = {
  google_tasks_api_disabled:
    "The Google Tasks API is not enabled in your Google Cloud project. Enable it, then sync again.",
  invalid_grant:
    "Google no longer accepts the stored permission. While your Google OAuth app is in Testing, Google expires it about every 7 days; it also ends if you revoke access. Reconnect Google Tasks.",
  google_insufficient_scope: "The stored permission does not include Tasks read access. Reconnect.",
  no_credentials: "No stored permission was found. Reconnect.",
  google_rate_limited: "Google is rate limiting requests; DoMyDamnHW will retry automatically.",
  mock_integration_in_live_mode:
    "This is a mock connection, which cannot run in live mode. Connect Google Tasks instead.",
  live_integration_in_mock_mode:
    "This server is in mock mode and does not contact Google or Canvas.",
  canvas_forbidden_scope_or_permission:
    "Canvas refused the request: your account may no longer have access to this course or feature.",
  canvas_token_rejected:
    "Canvas rejected your access token (expired, deleted or mistyped). Create a new token, replace CANVAS_ACCESS_TOKEN in .env.local and restart.",
  canvas_write_refused:
    "DoMyDamnHW blocked a non-read request to Canvas before it was sent. Nothing changed in Canvas.",
  canvas_endpoint_not_allowed:
    "DoMyDamnHW blocked a Canvas request outside its read-only list before it was sent.",
  canvas_not_configured:
    "Canvas is not set up in .env.local (CANVAS_BASE_URL and CANVAS_ACCESS_TOKEN).",
  canvas_throttled: "Canvas is rate limiting requests; DoMyDamnHW will retry automatically.",
  canvas_foreign_url_refused:
    "Canvas returned a link to another host, which DoMyDamnHW refuses to follow.",
  canvas_url_policy: "The Canvas host resolved to a disallowed network address; nothing was sent.",
  canvas_origin_mismatch:
    "This Canvas connection is for a different school address than the one configured. Reconnect.",
};

export function SyncStatus(props: {
  timezone: string;
  mode: "mock" | "live";
  provider?: "google_tasks" | "canvas";
  status: string;
  freshness: string;
  lastAttemptAt: Date | null;
  lastSuccessAt: Date | null;
  lastErrorCode: string | null;
  activeJobStatus?: string | null;
}) {
  const fmt = (d: Date | null) => (d ? formatInstant(d, props.timezone) : "never");
  const warn =
    props.freshness === "stale" || props.freshness === "failing" || props.status !== "active";
  const state =
    props.status === "needs_reconnect"
      ? `Reconnect required — ${props.provider === "canvas" ? "Canvas" : "Google"} rejected the stored permission.`
      : FRESHNESS_TEXT[props.freshness];
  const help =
    props.lastErrorCode && (props.freshness === "failing" || props.status !== "active")
      ? ERROR_HELP[props.lastErrorCode]
      : undefined;
  return (
    <div
      className="stack small sync-status"
      data-testid={props.provider === "canvas" ? "sync-status-canvas" : "sync-status"}
    >
      {warn ? (
        <p className="notice" role="alert">
          {state}
          {props.lastErrorCode && props.freshness === "failing"
            ? ` (code: ${props.lastErrorCode})`
            : ""}
        </p>
      ) : null}
      {help ? <p>{help}</p> : null}
      <div className="row">
        {warn ? null : (
          <strong className={props.freshness === "fresh" ? "ok" : undefined}>{state}</strong>
        )}
        <span className="badge">
          {props.provider === "canvas"
            ? props.mode === "mock"
              ? "Canvas (mock fixtures)"
              : "Canvas (read-only)"
            : props.mode === "mock"
              ? "Google Tasks (mock fixtures)"
              : "Google Tasks (read-only)"}
        </span>
        <span className="badge">{props.status}</span>
        {props.activeJobStatus ? <span className="badge">sync {props.activeJobStatus}</span> : null}
      </div>
      <p className="muted">
        Last successful sync: {fmt(props.lastSuccessAt)} · Last attempt: {fmt(props.lastAttemptAt)}
      </p>
    </div>
  );
}
