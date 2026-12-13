"use client";
import { useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { apiFetch, ClientApiError } from "./api-client";

const noopSubscribe = () => () => undefined;

const MODE_OPTIONS = [
  { id: "outline_only", label: "Outline only" },
  { id: "drafts_on", label: "Drafts on" },
  { id: "off", label: "Off" },
] as const;

export interface CourseModeRow {
  id: string;
  label: string;
  mode: string;
  mock: boolean;
}

/** One row per course plus the "No course" mode; each change is saved on its own. */
export function CourseModes(props: { courses: CourseModeRow[]; noCourseMode: string }) {
  return (
    <div className="stack small" data-testid="course-modes">
      <p className="muted">
        Outline only (default): outlines, source lists from your course material and feedback on
        your own draft. Drafts on: also full drafts, shown only to you and never submitted. Off: no
        AI assignment help (test prep still works). An open quiz or test only ever gets a source
        list. Scholar AI cannot see a course&apos;s AI policy, so the mode is your statement about
        it. Changing a mode cancels that course&apos;s open requests.
      </p>
      {props.courses.length === 0 ? (
        <p className="muted">No Canvas courses yet. Connect Canvas to set modes per course.</p>
      ) : null}
      {props.courses.map((c) => (
        <ModeRow
          key={c.id}
          testId={`course-mode-${c.id}`}
          label={c.label}
          mock={c.mock}
          current={c.mode}
          save={(mode) =>
            apiFetch<{ invalidated: number }>(`/courses/${c.id}/mode`, {
              method: "PUT",
              body: { mode },
            }).then((r) => r.invalidated)
          }
        />
      ))}
      <ModeRow
        testId="no-course-mode"
        label="No course (tasks not linked to a Canvas assignment)"
        mock={false}
        current={props.noCourseMode}
        save={(mode) =>
          apiFetch("/me/preferences", { method: "PATCH", body: { noCourseMode: mode } }).then(
            () => null,
          )
        }
      />
    </div>
  );
}

function ModeRow(props: {
  testId: string;
  label: string;
  mock: boolean;
  current: string;
  save: (mode: string) => Promise<number | null>;
}) {
  const router = useRouter();
  const hydrated = useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );
  const [mode, setMode] = useState(props.current);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const selectId = `${props.testId}-select`;

  async function submit(ev: React.FormEvent) {
    ev.preventDefault();
    setBusy(true);
    setStatus(null);
    try {
      const invalidated = await props.save(mode);
      setStatus(
        invalidated ? `Saved. ${invalidated} open request(s) are no longer valid.` : "Saved.",
      );
      router.refresh();
    } catch (e) {
      setStatus(e instanceof ClientApiError ? e.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="row" onSubmit={submit} data-testid={props.testId}>
      <label htmlFor={selectId} style={{ flex: 1, minWidth: 200 }}>
        {props.label} {props.mock ? <span className="badge mock">mock</span> : null}
      </label>
      <select id={selectId} value={mode} onChange={(e) => setMode(e.target.value)}>
        {MODE_OPTIONS.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}
          </option>
        ))}
      </select>
      <button
        type="submit"
        className="secondary"
        disabled={!hydrated || busy || mode === props.current}
      >
        Save
      </button>
      {status ? (
        <span role="status" className="small">
          {status}
        </span>
      ) : null}
    </form>
  );
}
