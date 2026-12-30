"use client";
import { useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import type { MaterialOption, StudyPlanView, TestCandidate, TestDateJson } from "@scholar/services";
import { instantToTimeZoneInput, timeZoneInputToInstant } from "@scholar/domain";
import { apiFetch, ClientApiError } from "./api-client";

const noopSubscribe = () => () => undefined;
const useHydrated = () =>
  useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );

const errorText = (e: unknown) =>
  e instanceof ClientApiError ? e.message : e instanceof Error ? e.message : "Request failed";

const splitTopics = (s: string) =>
  s
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);

type DateKind = TestDateJson["kind"];

/** "2026-11-10T15:00:00.000Z" → value for `<input type="datetime-local">` in `timeZone`. */
function toZoneInput(iso: string, timeZone: string): string {
  return instantToTimeZoneInput(new Date(iso), timeZone);
}

function DateFields(props: {
  idPrefix: string;
  timeZone: string;
  kind: DateKind;
  setKind: (k: DateKind) => void;
  local: string;
  setLocal: (v: string) => void;
  date: string;
  setDate: (v: string) => void;
}) {
  return (
    <fieldset className="stack small">
      <legend>Test date</legend>
      {(
        [
          ["instant", "Exact date and time"],
          ["date", "Date only (time unknown)"],
          ["unknown", "I don't know the date yet"],
        ] as const
      ).map(([k, label]) => (
        <label key={k} className="checkbox">
          <input
            type="radio"
            name={`${props.idPrefix}-date-kind`}
            checked={props.kind === k}
            onChange={() => props.setKind(k)}
          />
          {label}
        </label>
      ))}
      {props.kind === "instant" ? (
        <label>
          Date and time ({props.timeZone}){" "}
          <input
            type="datetime-local"
            value={props.local}
            onChange={(e) => props.setLocal(e.target.value)}
            required
          />
        </label>
      ) : null}
      {props.kind === "date" ? (
        <label>
          Date{" "}
          <input
            type="date"
            value={props.date}
            onChange={(e) => props.setDate(e.target.value)}
            required
          />
        </label>
      ) : null}
    </fieldset>
  );
}

function dateBody(kind: DateKind, local: string, date: string, timeZone: string): TestDateJson {
  if (kind === "instant") {
    const at = timeZoneInputToInstant(local, timeZone);
    if (!at) throw new Error("Enter a valid test date and time.");
    return { kind, at: at.toISOString() };
  }
  if (kind === "date") return { kind, date };
  return { kind: "unknown" };
}

/** Confirm a suggested test (or add one by hand). Detection never creates a test by itself. */
export function ConfirmTestForm(props: {
  candidate: TestCandidate | null;
  courses: Array<{ id: string; label: string }>;
  timeZone: string;
}) {
  const router = useRouter();
  const hydrated = useHydrated();
  const c = props.candidate;
  const id = c ? `${c.source}-${c.sourceId}` : "manual";
  const [title, setTitle] = useState(c?.title ?? "");
  const [courseId, setCourseId] = useState(c?.courseId ?? "");
  const [kind, setKind] = useState<DateKind>(c?.date.kind ?? "date");
  const [local, setLocal] = useState(
    c?.date.kind === "instant" ? toZoneInput(c.date.at, props.timeZone) : "",
  );
  const [date, setDate] = useState(c?.date.kind === "date" ? c.date.date : "");
  const [topics, setTopics] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(ev: React.FormEvent) {
    ev.preventDefault();
    setBusy(true);
    setStatus(null);
    try {
      const r = await apiFetch<{ id: string }>("/tests", {
        method: "POST",
        body: {
          source: c?.source ?? "manual",
          sourceId: c?.sourceId ?? null,
          title,
          courseId: courseId || null,
          // Keep Canvas's exact instant unless the owner changed it.
          date:
            c?.date.kind === "instant" &&
            kind === "instant" &&
            local === toZoneInput(c.date.at, props.timeZone)
              ? c.date
              : dateBody(kind, local, date, props.timeZone),
          topics: splitTopics(topics),
        },
      });
      router.push(`/study/tests/${r.id}`);
    } catch (e) {
      setStatus(errorText(e));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="stack" data-testid={`confirm-${id}`}>
      <label>
        Title{" "}
        <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} required />
      </label>
      <label>
        Course{" "}
        <select value={courseId} onChange={(e) => setCourseId(e.target.value)}>
          <option value="">No course</option>
          {props.courses.map((co) => (
            <option key={co.id} value={co.id}>
              {co.label}
            </option>
          ))}
        </select>
      </label>
      <DateFields
        idPrefix={id}
        timeZone={props.timeZone}
        kind={kind}
        setKind={setKind}
        local={local}
        setLocal={setLocal}
        date={date}
        setDate={setDate}
      />
      <label>
        Topics (optional, comma-separated){" "}
        <input value={topics} onChange={(e) => setTopics(e.target.value)} maxLength={1_000} />
      </label>
      <div className="row">
        <button type="submit" className={c ? undefined : "secondary"} disabled={!hydrated || busy}>
          {c ? "Confirm this test" : "Add test"}
        </button>
        {status ? (
          <span role="alert" className="error small">
            {status}
          </span>
        ) : null}
      </div>
    </form>
  );
}

export function EditTestForm(props: {
  testId: string;
  date: TestDateJson;
  topics: string[];
  timeZone: string;
}) {
  const router = useRouter();
  const hydrated = useHydrated();
  const [kind, setKind] = useState<DateKind>(props.date.kind);
  const [local, setLocal] = useState(
    props.date.kind === "instant" ? toZoneInput(props.date.at, props.timeZone) : "",
  );
  const [date, setDate] = useState(props.date.kind === "date" ? props.date.date : "");
  const [topics, setTopics] = useState(props.topics.join(", "));
  const [status, setStatus] = useState<string | null>(null);

  async function submit(ev: React.FormEvent) {
    ev.preventDefault();
    setStatus(null);
    try {
      const r = await apiFetch<{ invalidated: number }>(`/tests/${props.testId}`, {
        method: "PATCH",
        body: { date: dateBody(kind, local, date, props.timeZone), topics: splitTopics(topics) },
      });
      setStatus(
        r.invalidated
          ? `Saved. ${r.invalidated} open study request(s) are no longer valid.`
          : "Saved.",
      );
      router.refresh();
    } catch (e) {
      setStatus(errorText(e));
    }
  }

  return (
    <form onSubmit={submit} className="stack" data-testid="edit-test">
      <DateFields
        idPrefix="edit"
        timeZone={props.timeZone}
        kind={kind}
        setKind={setKind}
        local={local}
        setLocal={setLocal}
        date={date}
        setDate={setDate}
      />
      <label>
        Topics (comma-separated){" "}
        <input value={topics} onChange={(e) => setTopics(e.target.value)} maxLength={1_000} />
      </label>
      <div className="row">
        <button type="submit" className="secondary" disabled={!hydrated}>
          Save test details
        </button>
        {status ? (
          <span role="status" className="small">
            {status}
          </span>
        ) : null}
      </div>
    </form>
  );
}

/** Pick material and prepare a study-pack request. Preparing never contacts the AI provider. */
export function StudyRequestForm(props: { testId: string; material: MaterialOption[] }) {
  const router = useRouter();
  const hydrated = useHydrated();
  const [chosen, setChosen] = useState<Set<string>>(
    () => new Set(props.material.filter((m) => m.suggested).map((m) => m.id)),
  );
  const [notes, setNotes] = useState("");
  const [length, setLength] = useState("brief");
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const toggle = (id: string) =>
    setChosen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  async function submit(ev: React.FormEvent) {
    ev.preventDefault();
    setBusy(true);
    setStatus(null);
    try {
      await apiFetch("/proposals", {
        method: "POST",
        body: {
          action: "study.generate",
          testId: props.testId,
          parameters: {
            length,
            pageIds: props.material
              .filter((m) => m.kind === "course_page" && chosen.has(m.id))
              .map((m) => m.id),
            assignmentIds: props.material
              .filter((m) => m.kind === "canvas_assignment" && chosen.has(m.id))
              .map((m) => m.id),
            ...(notes.trim() ? { notes } : {}),
          },
        },
      });
      setStatus("Request prepared — review exactly what will be sent below before approving.");
      router.refresh();
    } catch (e) {
      setStatus(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="entry stack" data-testid="study-request">
      <fieldset>
        <legend>
          <h3>Material to study from</h3>
        </legend>
        {props.material.length === 0 ? (
          <p className="muted">
            No course pages or assignment descriptions for this test&apos;s course. Paste your own
            notes below.
          </p>
        ) : null}
        {props.material.map((m) => (
          <label key={m.id} className="checkbox">
            <input type="checkbox" checked={chosen.has(m.id)} onChange={() => toggle(m.id)} />
            <span>
              {m.kind === "course_page" ? "Course page" : "Assignment"}: {m.title}{" "}
              <span className="small muted">
                ({m.characters} characters){m.suggested ? " · suggested" : ""}
              </span>
            </span>
          </label>
        ))}
      </fieldset>
      <label>
        Your notes (optional){" "}
        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={4}
          maxLength={20_000}
          style={{ width: "100%" }}
        />
      </label>
      <label>
        Size{" "}
        <select value={length} onChange={(e) => setLength(e.target.value)} style={{ width: 160 }}>
          <option value="brief">Brief</option>
          <option value="standard">Standard</option>
        </select>
      </label>
      <div className="row">
        <button type="submit" disabled={!hydrated || busy}>
          Prepare study pack request
        </button>
        <span className="small muted">Preparing a request does not contact the AI provider.</span>
      </div>
      {status ? (
        <p role="status" className="small" data-testid="study-request-status">
          {status}
        </p>
      ) : null}
    </form>
  );
}

export function RescheduleButton(props: { planId: string }) {
  const router = useRouter();
  const hydrated = useHydrated();
  const [status, setStatus] = useState<string | null>(null);
  async function run() {
    setStatus(null);
    try {
      const r = await apiFetch<{ status: string; sessions: number }>(
        `/study-plans/${props.planId}/schedule`,
        { method: "POST", body: {} },
      );
      setStatus(`Rescheduled: ${r.sessions} session(s).`);
      router.refresh();
    } catch (e) {
      setStatus(errorText(e));
    }
  }
  return (
    <div className="row">
      <button type="button" className="secondary" onClick={run} disabled={!hydrated}>
        Recompute schedule
      </button>
      <span className="small muted">Uses your current availability and test date; no AI call.</span>
      {status ? (
        <span role="status" className="small">
          {status}
        </span>
      ) : null}
    </div>
  );
}

type Question = StudyPlanView["questions"][number];

function QuestionCard({ planId, q, n }: { planId: string; q: Question; n: number }) {
  const router = useRouter();
  const hydrated = useHydrated();
  const [answer, setAnswer] = useState("");
  const [revealed, setRevealed] = useState(false);
  const [result, setResult] = useState<{ correct: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function record(body: { answer: string; selfMarkedCorrect?: boolean }) {
    setError(null);
    try {
      const r = await apiFetch<{ correct: boolean }>(`/study-plans/${planId}/attempts`, {
        method: "POST",
        body: { itemId: q.id, ...body },
      });
      setResult(r);
      setRevealed(true);
      router.refresh();
    } catch (e) {
      setError(errorText(e));
    }
  }

  return (
    <article className="entry stack" data-testid="practice-question">
      <div>
        <h3>
          {n}. {q.prompt}
        </h3>
        <span className="badge">Practice — not the real test</span>{" "}
        {q.topic ? <span className="badge">{q.topic}</span> : null}
      </div>
      {q.choices.length > 0 ? (
        <fieldset className="stack">
          <legend>Choose one</legend>
          {q.choices.map((c) => (
            <label key={c} className="checkbox">
              <input
                type="radio"
                name={`q-${q.id}`}
                checked={answer === c}
                onChange={() => setAnswer(c)}
              />
              {c}
            </label>
          ))}
          <button
            type="button"
            onClick={() => record({ answer })}
            disabled={!hydrated || !answer || result !== null}
          >
            Check answer
          </button>
        </fieldset>
      ) : (
        <div className="stack">
          <label>
            Your answer{" "}
            <textarea
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
              rows={3}
              maxLength={2_000}
              style={{ width: "100%" }}
            />
          </label>
          {!revealed ? (
            <button
              type="button"
              className="secondary"
              onClick={() => setRevealed(true)}
              disabled={!hydrated || !answer.trim()}
            >
              Show the model answer
            </button>
          ) : null}
          {revealed && result === null ? (
            <div className="row">
              <span>Compare, then mark yourself:</span>
              <button type="button" onClick={() => record({ answer, selfMarkedCorrect: true })}>
                I got it right
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => record({ answer, selfMarkedCorrect: false })}
              >
                I got it wrong
              </button>
            </div>
          ) : null}
        </div>
      )}
      {result ? (
        <p data-testid="attempt-result" className={result.correct ? "ok" : "error"}>
          <strong>{result.correct ? "Correct." : "Not quite."}</strong>
        </p>
      ) : null}
      {revealed ? (
        <div className="stack">
          <p>
            <strong>Answer:</strong> {q.answer}
          </p>
          <p className="muted">{q.explanation}</p>
        </div>
      ) : null}
      {q.attempts > 0 && result === null ? (
        <p className="small muted">
          Answered {q.attempts} time(s) before; last time {q.lastCorrect ? "right" : "wrong"}.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="error">
          {error}
        </p>
      ) : null}
    </article>
  );
}

export function PracticeQuiz(props: { planId: string; questions: Question[] }) {
  return (
    <div className="stack" data-testid="practice-quiz">
      {props.questions.map((q, i) => (
        <QuestionCard key={q.id} planId={props.planId} q={q} n={i + 1} />
      ))}
    </div>
  );
}

const DAY_LABEL: Record<string, string> = {
  mon: "Monday",
  tue: "Tuesday",
  wed: "Wednesday",
  thu: "Thursday",
  fri: "Friday",
  sat: "Saturday",
  sun: "Sunday",
};

/** Weekly study availability, typed as "18:00-20:00, 21:00-22:00" per day. */
export function AvailabilityForm(props: {
  availability: Record<string, Array<{ start: string; end: string }>>;
}) {
  const router = useRouter();
  const hydrated = useHydrated();
  const [text, setText] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      Object.keys(DAY_LABEL).map((d) => [
        d,
        (props.availability[d] ?? []).map((w) => `${w.start}-${w.end}`).join(", "),
      ]),
    ),
  );
  const [status, setStatus] = useState<string | null>(null);

  async function submit(ev: React.FormEvent) {
    ev.preventDefault();
    setStatus(null);
    const body: Record<string, Array<{ start: string; end: string }>> = {};
    for (const d of Object.keys(DAY_LABEL)) {
      body[d] = (text[d] ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => {
          const [start = "", end = ""] = s.split("-").map((x) => x.trim());
          return { start, end };
        });
    }
    try {
      await apiFetch("/me/preferences", { method: "PATCH", body: { studyAvailability: body } });
      setStatus("Saved. Recompute a study pack's schedule to use it.");
      router.refresh();
    } catch (e) {
      setStatus(errorText(e));
    }
  }

  return (
    <form onSubmit={submit} className="stack small" data-testid="availability-form">
      <p className="muted">
        When you can study each week, in your timezone (24-hour, e.g. 18:00-20:00, 21:00-22:00).
        Study schedules only use these times and never reach a test.
      </p>
      {Object.entries(DAY_LABEL).map(([d, label]) => (
        <label key={d} className="availability-row">
          <span>{label}</span>
          <input
            value={text[d] ?? ""}
            onChange={(e) => setText({ ...text, [d]: e.target.value })}
            placeholder="none"
            maxLength={100}
          />
        </label>
      ))}
      <div className="row">
        <button type="submit" className="secondary" disabled={!hydrated}>
          Save availability
        </button>
        {status ? (
          <span role="status" className="small">
            {status}
          </span>
        ) : null}
      </div>
    </form>
  );
}
