"use client";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { usePathname, useRouter } from "next/navigation";
import { deviceTimezoneAction } from "@scholar/domain";
import { apiFetch } from "./api-client";

const noopSubscribe = () => () => {};
const DISMISS_KEY = "scholar.timezoneNotice.dismissed";

/** Pages with their own timezone form, which already offers the device zone. */
const PAGES_WITH_FORM = ["/settings", "/onboarding"];

function readDismissed(): string | null {
  try {
    return window.localStorage.getItem(DISMISS_KEY);
  } catch {
    return null;
  }
}

export function DeviceTimezone({ saved }: { saved: string | null }) {
  const router = useRouter();
  const pathname = usePathname();
  // Browser-only values; null during the server render so hydration always matches.
  const device = useSyncExternalStore(
    noopSubscribe,
    () => Intl.DateTimeFormat().resolvedOptions().timeZone ?? null,
    () => null,
  );
  const storedDismissed = useSyncExternalStore(noopSubscribe, readDismissed, () => null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const autoSaved = useRef(false);

  const action = deviceTimezoneAction(saved, device, dismissed ?? storedDismissed);

  async function save(zone: string) {
    await apiFetch("/me/preferences", { method: "PATCH", body: { timezone: zone } });
    router.refresh();
  }

  useEffect(() => {
    if (action.kind !== "save" || autoSaved.current) return;
    autoSaved.current = true;
    // On failure (e.g. a zone the server does not know) the UTC fallback and the timezone
    // form stay available; nothing else depends on this request.
    save(action.zone).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [action.kind]);

  if (action.kind !== "offer" || PAGES_WITH_FORM.some((p) => pathname?.startsWith(p))) {
    return null;
  }

  function keep() {
    const pair = `${saved}|${action.kind === "offer" ? action.zone : ""}`;
    try {
      window.localStorage.setItem(DISMISS_KEY, pair);
    } catch {
      // Private mode: dismiss for this page view only.
    }
    setDismissed(pair);
  }

  return (
    <p className="notice row timezone-notice" role="status" data-testid="timezone-mismatch">
      Dates here use {saved}, but this device reports {action.zone}.{" "}
      <span className="row">
        <button
          type="button"
          onClick={() =>
            save(action.zone).catch((err: unknown) =>
              setStatus(err instanceof Error ? err.message : "Could not save"),
            )
          }
        >
          Use {action.zone}
        </button>{" "}
        <button type="button" className="secondary" onClick={keep}>
          Keep {saved}
        </button>
      </span>
      {status ? <span className="small"> {status}</span> : null}
    </p>
  );
}
