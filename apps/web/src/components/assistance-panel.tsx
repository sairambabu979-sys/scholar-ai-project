"use client";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import type { ArtifactView, ProposalView, TaskAssistanceView } from "@scholar/services";
import { apiFetch, ClientApiError } from "./api-client";
import { Markdown } from "./markdown";

const noopSubscribe = () => () => undefined;
const useHydrated = () =>
  useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );

const MODE_OPTIONS = [
  {
    id: "outline_only",
    label: "Outline only (default) — outlines, source lists, feedback on my draft",
  },
  { id: "drafts_on", label: "Drafts on — also full drafts, shown only to me" },
  { id: "off", label: "Off — no AI assignment help" },
] as const;

const ALTERNATIVE_TEXT: Record<string, string> = {
  test_prep: "test prep",
  "assignment.outline": "Outline a plan",
  "assignment.sources": "List sources from my course material",
};

const STATUS_TEXT: Record<string, string> = {
  pending: "Waiting for your decision",
  approved: "Approved — queued",
  executing: "Running",
  succeeded: "Done",
  failed: "Failed — nothing was saved",
  unknown_outcome: "Outcome unknown — the AI request may have run; nothing was saved",
  expired: "Expired",
  cancelled: "Cancelled",
  invalidated: "No longer valid",
  rejected: "Rejected by you",
  draft: "Draft",
};

const REASON_TEXT: Record<string, string> = {
  superseded: "replaced by a newer request",
  policy_changed: "the quiz or test status changed",
  course_mode_changed: "the course's AI mode changed",
  payload_version_retired: "it was made before course modes and cannot run",
  sources_changed: "the assignment details changed",
  task_deleted: "the task was deleted",
  consent_withdrawn: "you withdrew AI data-use permission",
  ai_configuration_changed: "the AI configuration changed",
  approval_window_passed: "it did not start within 15 minutes of approval",
  decision_window_passed: "no decision within 24 hours",
  payload_integrity: "it failed an integrity check",
  ai_refused: "the AI declined this request",
  ai_timeout: "the AI request timed out",
  worker_lost_during_model_call: "the worker stopped during the AI request",
};

const usd = (v: string | number) => `$${Number(v).toFixed(4)}`;

function reasonText(code: string | null): string {
  if (!code) return "";
  if (code.startsWith("ai_output_invalid")) return "the AI output failed validation";
  return REASON_TEXT[code] ?? code.replaceAll("_", " ");
}

function errorText(e: unknown): string {
  if (e instanceof ClientApiError) return e.message;
  return e instanceof Error ? e.message : "Request failed";
}

/** Re-render while work is in flight so status changes appear without a reload. */
export function AutoRefresh(props: { active: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!props.active) return;
    const t = setInterval(() => router.refresh(), 2000);
    return () => clearInterval(t);
  }, [props.active, router]);
  return null;
}

export function AssistancePanel(props: {
  taskId: string;
  view: TaskAssistanceView;
  notice: string[];
  timeZone: string;
}) {
  const { view } = props;
  const inFlight = view.proposals.some((p) => p.status === "approved" || p.status === "executing");
  const waiting = inFlight || view.proposals.some((p) => p.status === "pending");
  const requests =
    view.proposals.length > 0 ? (
      <div className="entry stack" data-testid="proposals">
        <h3>Requests</h3>
        {view.proposals.slice(0, 5).map((p) => (
          <ProposalCard key={p.id} proposal={p} consent={view.consent} />
        ))}
      </div>
    ) : null;
  return (
    <section className="card stack" aria-labelledby="assist-heading" data-testid="assistance-panel">
      <AutoRefresh active={inFlight} />
      <h2 id="assist-heading">
        AI assistance{" "}
        {view.ai.available ? (
          view.ai.simulated ? (
            <span className="badge mock" data-testid="ai-mode">
              Mock AI — synthetic output, no model is called
            </span>
          ) : (
            <span className="badge" data-testid="ai-mode">
              {view.ai.model}
            </span>
          )
        ) : null}
      </h2>
      <p className="small muted">
        Nothing is sent to an AI provider until you approve a specific request. Scholar AI never
        submits work to Canvas or changes your tasks.
      </p>
      {!view.ai.available ? (
        <p className="notice" data-testid="ai-unavailable">
          {view.ai.message}
        </p>
      ) : null}

      <Brief view={view} />
      <ModeForm view={view} />
      {!view.consent ? <ConsentForm notice={props.notice} /> : null}
      {view.ai.available ? <RequestForm taskId={props.taskId} view={view} /> : null}

      {/* A request that needs you comes before saved results; finished ones come after. */}
      {waiting ? requests : null}
      {view.artifacts.length > 0 ? (
        <div className="entry stack" data-testid="artifacts">
          <h3>Saved results</h3>
          {view.artifacts.slice(0, 6).map((a) => (
            <ArtifactCard key={a.id} artifact={a} />
          ))}
        </div>
      ) : null}
      {waiting ? null : requests}
    </section>
  );
}

function Brief({ view }: { view: TaskAssistanceView }) {
  const b = view.context.brief;
  return (
    <details data-testid="assignment-brief">
      <summary>Assignment brief (built from your records, no AI)</summary>
      <div className="stack small">
        <p>
          <strong>{b.title}</strong> · {b.requirements.length} requirement lines · {b.rubric.length}{" "}
          rubric items
        </p>
        {b.missingInputs.length > 0 ? (
          <div>
            <strong>Missing</strong>
            <ul>
              {b.missingInputs.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          </div>
        ) : null}
        <div data-testid="course-material">
          <strong>Course pages that would be sent</strong>{" "}
          <span className="muted">
            (for an outline, feedback or draft; a source list may include more — each request lists
            exactly what it sends)
          </span>
          {b.courseMaterial.included.length > 0 ? (
            <ul>
              {b.courseMaterial.included.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          ) : (
            <p className="muted">None.</p>
          )}
          {b.courseMaterial.excluded.length > 0 ? (
            <>
              <strong>Relevant but left out</strong>
              <ul>
                {b.courseMaterial.excluded.map((e) => (
                  <li key={e.title}>
                    {e.title} — {e.reason}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </div>
        {b.uncertainty.length > 0 ? (
          <div>
            <strong>Uncertain</strong>
            <ul>
              {b.uncertainty.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </details>
  );
}

function ModeForm({ view }: { view: TaskAssistanceView }) {
  const router = useRouter();
  const hydrated = useHydrated();
  const current = view.context.mode;
  const [mode, setMode] = useState<string>(current.mode);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(ev: React.FormEvent) {
    ev.preventDefault();
    setBusy(true);
    setStatus(null);
    try {
      if (current.scope === "course" && current.courseId) {
        const r = await apiFetch<{ invalidated: number }>(`/courses/${current.courseId}/mode`, {
          method: "PUT",
          body: { mode },
        });
        setStatus(
          r.invalidated > 0
            ? `Saved. ${r.invalidated} open request(s) for this course are no longer valid.`
            : "Saved.",
        );
      } else {
        await apiFetch("/me/preferences", { method: "PATCH", body: { noCourseMode: mode } });
        setStatus("Saved. Open requests made under the old mode are no longer valid.");
      }
      router.refresh();
    } catch (e) {
      setStatus(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const scopeText =
    current.scope === "course" ? (current.courseName ?? "this course") : "tasks without a course";
  return (
    <form
      onSubmit={save}
      className="entry stack"
      aria-label="Course AI mode"
      data-testid="mode-form"
    >
      {view.context.restrictedAssessment ? (
        <p className="notice small" data-testid="restricted-notice">
          This is a quiz or test that is still open or upcoming. Whatever the mode, Scholar AI will
          only list study sources from your course material — never answers. Use test prep to study.
        </p>
      ) : null}
      <div className="field">
        <label htmlFor="course-mode">AI mode for {scopeText}</label>
        <select id="course-mode" value={mode} onChange={(e) => setMode(e.target.value)}>
          {MODE_OPTIONS.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
      </div>
      <p className="small muted">
        Scholar AI cannot see the course&apos;s AI policy. Choosing &ldquo;drafts on&rdquo; is your
        statement that the course allows it.
        {current.scope === "no_course" ? " This mode applies to every unlinked task." : ""}
      </p>
      <div className="row">
        <span className="badge" data-testid="current-mode">
          Current: {view.context.modeLabel}
        </span>
        <button
          type="submit"
          className="secondary"
          disabled={!hydrated || busy || mode === current.mode}
        >
          Save mode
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

export function ConsentForm({ notice }: { notice: string[] }) {
  const router = useRouter();
  const hydrated = useHydrated();
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function allow() {
    setError(null);
    try {
      await apiFetch("/me/preferences", { method: "PATCH", body: { aiDataUseConsent: true } });
      router.refresh();
    } catch (e) {
      setError(errorText(e));
    }
  }

  return (
    <div className="notice stack small" data-testid="ai-consent">
      <strong>Before approving AI help</strong>
      <ul>
        {notice.map((n) => (
          <li key={n}>{n}</li>
        ))}
      </ul>
      <label className="checkbox">
        <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />I
        allow Scholar AI to send the material listed on requests I approve to the AI provider.
      </label>
      <div>
        <button type="button" onClick={allow} disabled={!hydrated || !checked}>
          Save permission
        </button>
      </div>
      {error ? <p className="error">{error}</p> : null}
    </div>
  );
}

function RequestForm({ taskId, view }: { taskId: string; view: TaskAssistanceView }) {
  const router = useRouter();
  const hydrated = useHydrated();
  const firstAllowed = view.actions.find((a) => a.allowed)?.action ?? null;
  const [action, setAction] = useState<string>(firstAllowed ?? "assignment.outline");
  const [length, setLength] = useState("brief");
  const [focus, setFocus] = useState("");
  const [studentText, setStudentText] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function create(ev: React.FormEvent) {
    ev.preventDefault();
    setBusy(true);
    setStatus(null);
    try {
      await apiFetch("/proposals", {
        method: "POST",
        body: {
          action,
          taskId,
          parameters: {
            length,
            focus: focus.trim() || null,
            ...(action === "assignment.review" ? { studentText } : {}),
          },
        },
      });
      setStatus("Request prepared — review it below before approving.");
      router.refresh();
    } catch (e) {
      const alt = e instanceof ClientApiError ? e.details?.alternative : undefined;
      setStatus(
        `${errorText(e)}${typeof alt === "string" ? ` (Try: ${ALTERNATIVE_TEXT[alt] ?? alt})` : ""}`,
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={create}
      className="entry stack"
      aria-label="Request AI help"
      data-testid="request-form"
    >
      <fieldset>
        <legend>
          <h3>Request help</h3>
          <span className="muted">
            AI budget left, rolling 24 hours: {usd(view.budget.remainingUsd)}
          </span>
        </legend>
        {view.actions.map((a) => (
          <div key={a.action}>
            <label className="checkbox" data-testid={`action-${a.action}`}>
              <input
                type="radio"
                name="action"
                value={a.action}
                checked={action === a.action}
                disabled={!a.allowed}
                onChange={() => setAction(a.action)}
              />
              {a.label}
            </label>
            {!a.allowed && a.message ? (
              <p className="small muted blocked" data-testid={`action-blocked-${a.action}`}>
                {a.message}
              </p>
            ) : null}
          </div>
        ))}
      </fieldset>
      {firstAllowed === null ? (
        <p className="notice small" data-testid="no-actions">
          No assignment help is available under this mode.
        </p>
      ) : null}
      <div className="row">
        <div className="field">
          <label htmlFor="req-length">Length</label>
          <select id="req-length" value={length} onChange={(e) => setLength(e.target.value)}>
            <option value="brief">Brief</option>
            <option value="standard">Standard</option>
          </select>
        </div>
        <div className="field" style={{ flex: 1, minWidth: 200 }}>
          <label htmlFor="req-focus">Focus (optional)</label>
          <input
            id="req-focus"
            value={focus}
            onChange={(e) => setFocus(e.target.value)}
            maxLength={500}
            style={{ width: "100%" }}
          />
        </div>
      </div>
      {action === "assignment.review" ? (
        <div className="field">
          <label htmlFor="req-work">Your work to review</label>
          <textarea
            id="req-work"
            value={studentText}
            onChange={(e) => setStudentText(e.target.value)}
            rows={6}
            maxLength={20_000}
            style={{ width: "100%" }}
            required
          />
        </div>
      ) : null}
      <div className="row">
        <button
          type="submit"
          className={view.proposals.some((p) => p.status === "pending") ? "secondary" : undefined}
          disabled={!hydrated || busy || firstAllowed === null}
        >
          Prepare request
        </button>
        <span className="small muted">Preparing a request does not contact the AI provider.</span>
      </div>
      {status ? (
        <p role="status" className="small" data-testid="request-status">
          {status}
        </p>
      ) : null}
    </form>
  );
}

export function ProposalCard({
  proposal: p,
  consent,
}: {
  proposal: ProposalView;
  consent: boolean;
}) {
  const router = useRouter();
  const hydrated = useHydrated();
  // One key per decision attempt on this card: a retried click replays rather than duplicates.
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function decide(decision: "approve" | "reject") {
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/proposals/${p.id}/decision`, {
        method: "POST",
        headers: { "idempotency-key": key },
        body: { decision, expectedHash: p.payloadHash },
      });
      router.refresh();
    } catch (e) {
      setError(errorText(e));
      // A refused decision (consent, budget) may be retried later with a fresh key.
      setKey(crypto.randomUUID());
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/proposals/${p.id}/cancel`, { method: "POST", body: {} });
      router.refresh();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const open = p.status === "pending";
  return (
    <article className="entry stack" data-testid="proposal" data-status={p.status}>
      <div className="row">
        <h4>{p.actionLabel}</h4>
        <span className="badge status" data-testid="proposal-status">
          {STATUS_TEXT[p.status] ?? p.status}
        </span>
        {p.simulated ? <span className="badge mock">mock AI</span> : null}
        <span className="small muted">revision {p.revision}</span>
      </div>
      {p.statusReason && !open && p.status !== "succeeded" ? (
        <p className="small muted">Reason: {reasonText(p.statusReason)}</p>
      ) : null}
      {open ? (
        <div className="stack small" data-testid="approval-review">
          <p>
            <strong>Exactly what you are approving</strong>
          </p>
          <dl className="facts">
            <div>
              <dt>Help</dt>
              <dd>
                {p.actionLabel} ({p.parameters.length}
                {p.parameters.focus ? `, focus: ${p.parameters.focus}` : ""})
              </dd>
            </div>
            {p.policy ? (
              <>
                <div data-testid="approval-mode">
                  <dt>Course mode</dt>
                  <dd>
                    {p.policy.modeLabel} ·{" "}
                    {p.policy.scope === "course" ? (p.policy.courseName ?? "course") : "No course"}
                  </dd>
                </div>
                <div data-testid="approval-constraint">
                  <dt>Rule applied</dt>
                  <dd>{p.policy.constraintLabel}</dd>
                </div>
              </>
            ) : null}
            {p.test ? (
              <>
                <div data-testid="approval-test">
                  <dt>Test</dt>
                  <dd>
                    {p.test.title}
                    {p.test.courseName ? ` · ${p.test.courseName}` : ""}
                    {p.test.topics.length ? ` · topics: ${p.test.topics.join(", ")}` : ""}
                  </dd>
                </div>
                <div data-testid="approval-constraint">
                  <dt>Rule applied</dt>
                  <dd>
                    study material and new practice questions only — never answers to the real test.
                    The schedule is computed by Scholar AI, not the AI model.
                  </dd>
                </div>
              </>
            ) : null}
            <div>
              <dt>AI</dt>
              <dd>
                {p.simulated ? "mock provider (no model is called)" : `${p.provider} · ${p.model}`}
              </dd>
            </div>
            <div data-testid="approval-cost">
              <dt>Cost ceiling</dt>
              <dd>
                <strong>{usd(p.costCeilingUsd)}</strong>
                {p.simulated ? " (simulated)" : ""}
              </dd>
            </div>
            <div>
              <dt>Decide by</dt>
              <dd>{new Date(p.expiresAt).toLocaleString()}</dd>
            </div>
          </dl>
          <div>
            <strong>Material that will be sent ({p.sources.length})</strong>
            <ul data-testid="approval-sources">
              {p.sources.map((s) => (
                <li key={s.snapshotId}>
                  <details>
                    <summary>
                      {s.label} · {s.kindLabel}: {s.title} ({s.characters} characters)
                    </summary>
                    <p className="task-notes">{s.preview}</p>
                  </details>
                </li>
              ))}
            </ul>
          </div>
          <div>
            <strong>Effects</strong>
            <ul>
              {p.effects.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          </div>
          <p className="muted">Request fingerprint: {p.payloadHash.slice(0, 12)}…</p>
          {!consent ? (
            <p className="notice">Save AI data-use permission above before approving.</p>
          ) : null}
          <div className="row">
            <button
              type="button"
              onClick={() => decide("approve")}
              disabled={!hydrated || busy || !consent}
            >
              Approve this request
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => decide("reject")}
              disabled={!hydrated || busy}
            >
              Reject
            </button>
          </div>
        </div>
      ) : null}
      {p.status === "approved" || p.status === "executing" ? (
        <div className="row">
          <span className="small muted" role="status">
            {p.status === "approved" ? "Queued for the worker…" : "Generating…"}
          </span>
          <button type="button" className="danger" onClick={cancel} disabled={!hydrated || busy}>
            Cancel
          </button>
        </div>
      ) : null}
      {p.status === "succeeded" && p.execution?.studyPlanId ? (
        <p>
          <a href={`/study/plans/${p.execution.studyPlanId}`} data-testid="open-study-plan">
            Open the study pack
          </a>
        </p>
      ) : null}
      {error ? (
        <p className="error small" role="alert" data-testid="proposal-error">
          {error}
        </p>
      ) : null}
    </article>
  );
}

function ArtifactCard({ artifact: a }: { artifact: ArtifactView }) {
  const router = useRouter();
  const hydrated = useHydrated();
  const [editing, setEditing] = useState(false);
  const [content, setContent] = useState(a.contentMarkdown);
  const [error, setError] = useState<string | null>(null);

  async function patch(body: Record<string, unknown>) {
    setError(null);
    try {
      await apiFetch(`/artifacts/${a.id}`, { method: "PATCH", body });
      setEditing(false);
      router.refresh();
    } catch (e) {
      setError(errorText(e));
    }
  }

  return (
    <article className="entry stack" data-testid="artifact">
      <div className="row">
        <h4>{a.title}</h4>
        <span className="badge">
          {a.kind} v{a.version}
        </span>
        <span className="badge">{a.origin === "ai" ? "AI draft" : "edited by you"}</span>
        {a.simulated ? <span className="badge mock">mock output</span> : null}
        <span className="badge" data-testid="review-status">
          {a.reviewStatus === "reviewed" ? "reviewed" : "not reviewed yet"}
        </span>
      </div>
      <p className="small muted">
        Check accuracy, citations and that this use is allowed before relying on it. Scholar AI did
        not submit anything.
      </p>
      {editing ? (
        <div className="stack">
          <div className="field">
            <label htmlFor={`edit-${a.id}`}>Edit (saves a new version; no AI involved)</label>
            <textarea
              id={`edit-${a.id}`}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              rows={12}
              style={{ width: "100%" }}
              maxLength={40_000}
            />
          </div>
          <div className="row">
            <button
              type="button"
              onClick={() => patch({ contentMarkdown: content })}
              disabled={!hydrated}
            >
              Save new version
            </button>
            <button type="button" className="secondary" onClick={() => setEditing(false)}>
              Discard
            </button>
          </div>
        </div>
      ) : (
        <div className="artifact-body markdown" data-testid="artifact-content">
          <Markdown text={a.contentMarkdown} />
        </div>
      )}
      {a.citations.length > 0 ? (
        <div className="small">
          <strong>Sources cited</strong>
          <ul data-testid="artifact-citations">
            {a.citations.map((c, i) => (
              <li key={i}>
                {c.label} · {c.sourceTitle}: “{c.excerpt}”
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {a.limitations.length > 0 ? (
        <div className="small">
          <strong>Limitations</strong>
          <ul>
            {a.limitations.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {a.studentReviewChecklist.length > 0 ? (
        <div className="small">
          <strong>Before you use it, check</strong>
          <ul>
            {a.studentReviewChecklist.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="row">
        <a
          className="button secondary"
          href={`/api/v1/artifacts/${a.id}/export`}
          data-testid="artifact-export"
        >
          Download Markdown
        </a>
        {!editing ? (
          <button
            type="button"
            className="secondary"
            onClick={() => setEditing(true)}
            disabled={!hydrated}
          >
            Edit
          </button>
        ) : null}
        {a.reviewStatus !== "reviewed" ? (
          <button
            type="button"
            className="secondary"
            onClick={() => patch({ reviewStatus: "reviewed" })}
            disabled={!hydrated}
          >
            Mark as reviewed
          </button>
        ) : null}
      </div>
      {error ? <p className="error small">{error}</p> : null}
    </article>
  );
}
