import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { getProfile, getTaskContext, listAssignmentsForMatching } from "@scholar/db";
import {
  DEADLINE_SOURCE_LABEL,
  effectiveDeadline,
  formatDateOnly,
  formatInstant,
} from "@scholar/domain";
import { AI_DATA_USE_NOTICE, getTaskAssistance } from "@scholar/services";
import { requirePageUser } from "@/lib/session";
import { db } from "@/lib/db";
import { aiAvailability, linkCandidates } from "@/lib/services";
import { AssistancePanel } from "@/components/assistance-panel";
import { AssignmentPicker, ConfirmLinkButton, UnlinkButton } from "@/components/task-link-actions";
import { ManualContextForm } from "@/components/manual-context-form";

export const dynamic = "force-dynamic";

const SUBMISSION_LABEL: Record<string, string> = {
  unsubmitted: "Not submitted",
  submitted: "Submitted",
  graded: "Graded",
  pending_review: "Pending review",
  unavailable: "Not available — this Canvas connection is not allowed to read submission status",
};

export default async function TaskPage(props: { params: Promise<{ id: string }> }) {
  const user = await requirePageUser();
  const { id } = await props.params;
  if (!z.uuid().safeParse(id).success) notFound();
  const [profile, ctx] = await Promise.all([
    getProfile(db(), user.id),
    getTaskContext(db(), user.id, id),
  ]);
  if (!ctx || !profile) notFound();
  const tz = profile.timezone;
  const a =
    ctx.link?.assignment && ctx.link.assignment.integration.status !== "disconnected"
      ? ctx.link.assignment
      : null;
  const deadline = effectiveDeadline(
    {
      manualDueAt: ctx.manualContext?.dueAt,
      manualDueDate: ctx.manualContext?.dueDate,
      canvasDueAt: a?.available ? a.dueAt : null,
      googleDueDate: ctx.dueDate,
    },
    tz,
  );
  const candidates = a ? null : await linkCandidates(user.id, ctx.id, tz);
  const allAssignments =
    a || !candidates?.canvasConnected ? [] : await listAssignmentsForMatching(db(), user.id);
  const rubric = (a?.rubric as Array<{ description: string; points: number | null }> | null) ?? [];
  const assistance = await getTaskAssistance(
    { db: db(), now: new Date(), ai: aiAvailability() },
    { userId: user.id, taskId: ctx.id, timeZone: tz },
  );

  return (
    <>
      <section className="hero hero-full-bleed" aria-label="Task overview">
        <div className="hero-inner">
          <div className="hero-copy">
            <p className="small hero-back">
              <Link href="/dashboard">← Dashboard</Link>
            </p>
            <h1 data-testid="task-title">{ctx.title || "(untitled)"}</h1>
          </div>
          {deadline ? (
            <p className="hero-fact" data-testid="effective-deadline">
              <span className="hero-fact-label">Deadline</span>
              <strong>
                {deadline.instant
                  ? formatInstant(deadline.instant, tz)
                  : formatDateOnly(deadline.date)}
              </strong>
              <span>from {DEADLINE_SOURCE_LABEL[deadline.source]}</span>
            </p>
          ) : (
            <p className="hero-fact">
              <span className="hero-fact-label">Deadline</span>
              <span>No deadline from any source.</span>
            </p>
          )}
        </div>
      </section>

      {deadline && deadline.conflicts.length > 0 ? (
        <p className="notice" data-testid="deadline-conflict">
          Sources disagree:{" "}
          {deadline.conflicts
            .map((c) => `${DEADLINE_SOURCE_LABEL[c.source]} says ${formatDateOnly(c.date)}`)
            .join("; ")}
          . The {DEADLINE_SOURCE_LABEL[deadline.source]} value is used.
        </p>
      ) : null}

      <div className="split">
        <div>
          <section className="card" aria-labelledby="canvas-heading">
            <h2 id="canvas-heading">Canvas assignment</h2>
            {a ? (
              <div className="stack" data-testid="assignment-detail">
                <div>
                  <h3>{a.title}</h3>
                  <p className="muted">
                    {a.course.courseCode ?? a.course.name}{" "}
                    {a.integration.mode === "mock" ? (
                      <span className="badge mock">synthetic</span>
                    ) : null}
                    {!a.available ? (
                      <span className="badge">no longer available in Canvas</span>
                    ) : null}
                  </p>
                </div>
                {a.isQuiz ? (
                  <p className="notice small" data-testid="quiz-notice">
                    This is a quiz or test. Scholar AI shows its details for planning only and never
                    opens, starts or answers quizzes.
                  </p>
                ) : null}
                <dl className="facts">
                  <div>
                    <dt>Due</dt>
                    <dd>{a.dueAt ? formatInstant(a.dueAt, tz) : "no due date"}</dd>
                  </div>
                  {a.unlockAt ? (
                    <div>
                      <dt>Opens</dt>
                      <dd>{formatInstant(a.unlockAt, tz)}</dd>
                    </div>
                  ) : null}
                  {a.lockAt ? (
                    <div>
                      <dt>Closes</dt>
                      <dd>{formatInstant(a.lockAt, tz)}</dd>
                    </div>
                  ) : null}
                  {a.pointsPossible !== null ? (
                    <div>
                      <dt>Points</dt>
                      <dd>{a.pointsPossible}</dd>
                    </div>
                  ) : null}
                  {a.submissionTypes.length > 0 ? (
                    <div>
                      <dt>Submission</dt>
                      <dd>{a.submissionTypes.join(", ").replaceAll("_", " ")}</dd>
                    </div>
                  ) : null}
                  <div data-testid="submission-status">
                    <dt>Your submission</dt>
                    <dd>
                      {a.submission
                        ? (SUBMISSION_LABEL[a.submission.status] ?? a.submission.status)
                        : "unknown"}
                      {a.submission?.missing ? " · marked missing" : ""}
                      {a.submission?.late ? " · late" : ""}
                    </dd>
                  </div>
                </dl>
                {a.htmlUrl ? (
                  <p>
                    <a
                      className="button secondary"
                      href={a.htmlUrl}
                      target="_blank"
                      rel="noopener noreferrer nofollow"
                      data-testid="open-in-canvas"
                    >
                      Open in Canvas
                    </a>
                  </p>
                ) : null}
                {a.descriptionText ? (
                  <div className="entry">
                    <h4>Description (from Canvas, shown as plain text)</h4>
                    <p className="task-notes" data-testid="assignment-description">
                      {a.descriptionText}
                    </p>
                  </div>
                ) : null}
                {rubric.length > 0 ? (
                  <div className="entry">
                    <h4>Rubric</h4>
                    <dl className="facts facts-end">
                      {rubric.map((r, i) => (
                        <div key={i}>
                          <dt>{r.description}</dt>
                          {r.points !== null ? <dd>{r.points} pts</dd> : null}
                        </div>
                      ))}
                    </dl>
                  </div>
                ) : null}
                <div className="entry row">
                  <UnlinkButton taskId={ctx.id} />
                  <span className="small muted">
                    Linked by you (
                    {ctx.link!.method === "url"
                      ? "Canvas link in the task"
                      : ctx.link!.method === "suggested"
                        ? "confirmed suggestion"
                        : "chosen from list"}
                    ).
                  </span>
                </div>
              </div>
            ) : !candidates?.canvasConnected ? (
              <p className="muted small" data-testid="canvas-not-connected">
                Canvas is not connected, so there are no assignments to link. Add the details
                yourself below.
              </p>
            ) : (
              <div className="stack">
                {candidates.candidates.length === 0 ? (
                  <p className="muted small">No likely matches in your Canvas courses.</p>
                ) : (
                  <ul className="task-list" data-testid="link-candidates">
                    {candidates.candidates.map((c, i) => (
                      <li key={c.assignmentId} className="task-item" data-testid="link-candidate">
                        <div className="task-title">{c.assignment.title}</div>
                        {c.assignment.dueAt ? (
                          <div className="task-due">
                            <strong>due {formatInstant(new Date(c.assignment.dueAt), tz)}</strong>
                          </div>
                        ) : null}
                        <div className="small muted">
                          {c.assignment.courseCode ?? c.assignment.courseName}
                        </div>
                        <div className="small muted">
                          {c.method === "url"
                            ? "Exact match"
                            : `Suggestion (${Math.round(c.confidence * 100)}%)`}
                          : {c.reasons.join("; ")}
                        </div>
                        <ConfirmLinkButton
                          taskId={ctx.id}
                          assignmentId={c.assignmentId}
                          method={c.method}
                          confidence={c.confidence}
                          reasons={c.reasons}
                          expectedTaskVersion={ctx.versionHash}
                          label="Confirm this assignment"
                          primary={i === 0}
                        />
                      </li>
                    ))}
                  </ul>
                )}
                <p className="small muted">Nothing is linked until you confirm one.</p>
                <AssignmentPicker
                  taskId={ctx.id}
                  expectedTaskVersion={ctx.versionHash}
                  options={allAssignments
                    .filter((x) => x.available)
                    .map((x) => ({
                      id: x.id,
                      label: `${x.course.courseCode ?? x.course.name} — ${x.title}`,
                    }))}
                />
              </div>
            )}
          </section>

          <section className="card" aria-labelledby="manual-heading">
            {/* Only needed without a Canvas assignment, so it folds away once one is linked. */}
            <details className="fold" open={!a || Boolean(ctx.manualContext)}>
              <summary>
                <h2 id="manual-heading">Your assignment details</h2>
              </summary>
              <div className="stack">
                <p className="small muted">
                  Use this when the assignment is not in Canvas or Canvas is unavailable. A due date
                  here overrides other sources.
                </p>
                <ManualContextForm
                  taskId={ctx.id}
                  defaultTitle={ctx.title}
                  existing={
                    ctx.manualContext
                      ? {
                          title: ctx.manualContext.title,
                          requirements: ctx.manualContext.requirements,
                          sources: ctx.manualContext.sources,
                          dueDate: ctx.manualContext.dueDate,
                          version: ctx.manualContext.version,
                        }
                      : null
                  }
                />
                {ctx.manualContext && ctx.manualContext.sources.length > 0 ? (
                  <ul className="small" data-testid="manual-sources">
                    {ctx.manualContext.sources.map((s) => (
                      <li key={s}>
                        <a href={s} target="_blank" rel="noopener noreferrer nofollow">
                          {s}
                        </a>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            </details>
          </section>

          {assistance ? (
            <AssistancePanel
              taskId={ctx.id}
              view={assistance}
              notice={AI_DATA_USE_NOTICE}
              timeZone={tz}
            />
          ) : null}
        </div>
        <div className="side">
          <section className="card card-quiet" aria-labelledby="deadline-heading">
            <h2 id="deadline-heading">Dates from each source</h2>
            <dl className="facts small">
              <div>
                <dt>Google Tasks</dt>
                <dd className={deadline?.source === "google" ? undefined : "muted"}>
                  {ctx.dueDate ? formatDateOnly(ctx.dueDate) : "none"}
                </dd>
              </div>
              {a ? (
                <div>
                  <dt>Canvas</dt>
                  <dd className={deadline?.source === "canvas" ? undefined : "muted"}>
                    {a.dueAt ? formatInstant(a.dueAt, tz) : "none"}
                  </dd>
                </div>
              ) : null}
              {ctx.manualContext ? (
                <div>
                  <dt>Your override</dt>
                  <dd className={deadline?.source === "manual" ? undefined : "muted"}>
                    {ctx.manualContext.dueAt
                      ? formatInstant(ctx.manualContext.dueAt, tz)
                      : ctx.manualContext.dueDate
                        ? formatDateOnly(ctx.manualContext.dueDate)
                        : "none"}
                  </dd>
                </div>
              ) : null}
            </dl>
          </section>

          <section className="card card-quiet" aria-labelledby="task-heading">
            <h2 id="task-heading">In Google Tasks</h2>
            <p className="small muted">
              List: {ctx.taskList.title} · {ctx.status === "completed" ? "completed" : "open"}
              {ctx.integration.mode === "mock" ? " · synthetic" : ""}
            </p>
            {ctx.notes ? (
              <p className="task-notes small">{ctx.notes}</p>
            ) : (
              <p className="muted small">No notes.</p>
            )}
          </section>
        </div>
      </div>
    </>
  );
}
