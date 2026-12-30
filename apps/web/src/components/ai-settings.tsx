"use client";
import { useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { apiFetch, ClientApiError } from "./api-client";

const noopSubscribe = () => () => undefined;

export function AiSettings(props: {
  consent: boolean;
  notice: string[];
  limitUsd: number | null;
  deploymentLimitUsd: number;
  spentUsd: number;
  remainingUsd: number;
}) {
  const router = useRouter();
  const hydrated = useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );
  const [limit, setLimit] = useState(props.limitUsd === null ? "" : props.limitUsd.toFixed(2));
  const [status, setStatus] = useState<string | null>(null);

  async function save(body: Record<string, unknown>, done: string) {
    setStatus(null);
    try {
      await apiFetch("/me/preferences", { method: "PATCH", body });
      setStatus(done);
      router.refresh();
    } catch (e) {
      setStatus(e instanceof ClientApiError ? e.message : "Could not save");
    }
  }

  return (
    <div className="stack" data-testid="ai-settings">
      <p data-testid="ai-consent-status">
        AI data-use permission: <strong>{props.consent ? "allowed" : "not allowed"}</strong>
      </p>
      <ul className="small muted">
        {props.notice.map((n) => (
          <li key={n}>{n}</li>
        ))}
      </ul>
      <div className="row">
        {props.consent ? (
          <button
            type="button"
            className="danger"
            disabled={!hydrated}
            onClick={() =>
              save(
                { aiDataUseConsent: false },
                "Permission withdrawn. Approved requests that have not started will not run.",
              )
            }
          >
            Withdraw permission
          </button>
        ) : (
          <button
            type="button"
            className="secondary"
            disabled={!hydrated}
            onClick={() => save({ aiDataUseConsent: true }, "Permission saved.")}
          >
            Allow
          </button>
        )}
      </div>
      <dl className="facts entry">
        <div>
          <dt>Spent in the last 24 hours</dt>
          <dd>${props.spentUsd.toFixed(4)}</dd>
        </div>
        <div>
          <dt>Remaining</dt>
          <dd>${props.remainingUsd.toFixed(4)}</dd>
        </div>
        <div>
          <dt>Deployment limit</dt>
          <dd>${props.deploymentLimitUsd.toFixed(2)}</dd>
        </div>
      </dl>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save(
            { aiDailyLimitUsd: limit.trim() === "" ? null : Number(limit) },
            "Spending limit saved.",
          );
        }}
      >
        <label htmlFor="ai-limit">Your own 24-hour limit (USD, blank = deployment limit)</label>
        <div className="row">
          <input
            id="ai-limit"
            inputMode="decimal"
            pattern="^\d{0,4}(\.\d{0,2})?$"
            value={limit}
            onChange={(e) => setLimit(e.target.value)}
            style={{ width: 120 }}
          />
          <button type="submit" className="secondary" disabled={!hydrated}>
            Save limit
          </button>
        </div>
      </form>
      {status ? <p role="status">{status}</p> : null}
    </div>
  );
}
