import type { loadAccountState } from "@/lib/account-state";
import { ConnectButton } from "./connect-button";
import { DisconnectButton } from "./disconnect-button";
import { SyncButton } from "./sync-button";
import { SyncStatus } from "./sync-status";

type AccountState = Awaited<ReturnType<typeof loadAccountState>>;

/** Canvas connection state, or an honest "unavailable" with the manual fallback. */
export function CanvasConnection(props: {
  state: AccountState;
  returnTo: "/onboarding" | "/settings";
  showDisconnect: boolean;
}) {
  const { profile, activeCanvas, canvasAvailability, canvasOrigin, canvasCourseCount } =
    props.state;
  const unavailable = (
    <p className="notice" data-testid="canvas-unavailable">
      Canvas isn&apos;t set up. To read your courses, add <code>CANVAS_BASE_URL</code> and your
      personal <code>CANVAS_ACCESS_TOKEN</code> to <code>.env.local</code> (see docs/LOCAL_SETUP.md)
      and restart. You can still add assignment details by hand on any task; Google Tasks does not
      depend on Canvas.
    </p>
  );

  if (activeCanvas && !(activeCanvas.mode === "mock" && canvasAvailability !== "mock")) {
    return (
      <div className="stack" data-testid="canvas-connected">
        <SyncStatus
          timezone={profile.timezone}
          mode={activeCanvas.mode}
          provider="canvas"
          status={activeCanvas.status}
          freshness={activeCanvas.freshness}
          lastAttemptAt={activeCanvas.lastAttemptAt}
          lastSuccessAt={activeCanvas.lastSuccessAt}
          lastErrorCode={activeCanvas.lastErrorCode}
          activeJobStatus={activeCanvas.activeJob?.status ?? null}
        />
        <p className="small muted">
          Granted capability:{" "}
          <strong>
            {activeCanvas.mode === "mock"
              ? "read synthetic courses (mock)"
              : "read-only courses, assignments, pages and calendar"}
          </strong>
          . {canvasCourseCount} course{canvasCourseCount === 1 ? "" : "s"} imported. Scholar AI only
          sends read (GET) requests: it never submits work, opens quizzes or changes anything in
          Canvas.
        </p>
        {activeCanvas.status === "active" ? <SyncButton integrationId={activeCanvas.id} /> : null}
        {activeCanvas.status === "needs_reconnect" && canvasAvailability === "live" ? (
          <p className="small notice">
            Canvas rejected your token. Create a new one in Canvas (Account → Settings → Approved
            integrations), replace <code>CANVAS_ACCESS_TOKEN</code> in <code>.env.local</code>,
            restart Scholar AI, then reconnect.
          </p>
        ) : null}
        {activeCanvas.status === "needs_reconnect" && canvasAvailability === "live" ? (
          <ConnectButton
            endpoint="/integrations/canvas/connect"
            allowedRedirectOrigin={canvasOrigin}
            returnTo={props.returnTo}
            label="Reconnect Canvas"
            syncedMessage="Courses imported."
          />
        ) : null}
        {props.showDisconnect ? (
          <div className="entry">
            <DisconnectButton integrationId={activeCanvas.id} />
          </div>
        ) : null}
      </div>
    );
  }
  if (canvasAvailability === "unavailable") return unavailable;
  return (
    <div className="stack">
      <p className="small">
        {canvasAvailability === "mock"
          ? "Mock mode connects a labelled synthetic Canvas with invented courses. It never contacts Canvas."
          : `Reads your courses, assignments, course pages and calendar from ${canvasOrigin} with the personal token in .env.local. Scholar AI only sends read (GET) requests and never stores the token.`}
      </p>
      <ConnectButton
        endpoint="/integrations/canvas/connect"
        allowedRedirectOrigin={canvasOrigin}
        returnTo={props.returnTo}
        label={
          canvasAvailability === "mock"
            ? "Connect mock Canvas (synthetic data)"
            : "Connect Canvas (read-only)"
        }
        syncedMessage="Courses imported."
        secondary
      />
    </div>
  );
}
