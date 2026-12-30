"use client";
import { useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { apiFetch } from "./api-client";

const noopSubscribe = () => () => {};

/**
 * `zones` must come from the server (`listTimeZones`): building the list here from
 * `Intl.supportedValuesOf` gives different options in Node and in the browser, which breaks
 * hydration (Node 22 omits "UTC"; Safari lists it).
 */
export function TimezoneForm({ current, zones }: { current: string; zones: readonly string[] }) {
  const router = useRouter();
  const [value, setValue] = useState(current);
  // Device timezone is only known in the browser; null during server render.
  const detected = useSyncExternalStore(
    noopSubscribe,
    () => Intl.DateTimeFormat().resolvedOptions().timeZone ?? null,
    () => null,
  );
  const [status, setStatus] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setStatus(null);
    try {
      await apiFetch("/me/preferences", { method: "PATCH", body: { timezone: value } });
      setStatus("Saved");
      router.refresh();
    } catch (err) {
      setStatus(err instanceof Error ? err.message : "Could not save");
    }
  }

  return (
    <form onSubmit={save} className="stack">
      <div>
        <label htmlFor="timezone">Timezone</label>
        <div className="row">
          <select id="timezone" value={value} onChange={(e) => setValue(e.target.value)}>
            {(zones.includes(value) ? zones : [value, ...zones]).map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </select>
          <button type="submit" className={value === current ? "secondary" : undefined}>
            Save timezone
          </button>
          {status ? (
            <span role="status" className="small">
              {status}
            </span>
          ) : null}
        </div>
      </div>
      {detected && detected !== value ? (
        <p className="row small muted">
          Your device reports {detected}.{" "}
          <button type="button" className="secondary" onClick={() => setValue(detected)}>
            Use it
          </button>
        </p>
      ) : null}
    </form>
  );
}
