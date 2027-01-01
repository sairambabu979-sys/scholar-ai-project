import { notFound } from "next/navigation";
import { z } from "zod";
import { getProfile } from "@scholar/db";
import { formatInstant } from "@scholar/domain";
import { getStudyPlanView } from "@scholar/services";
import { requirePageUser } from "@/lib/session";
import { db } from "@/lib/db";
import { Hero } from "@/components/hero";
import { Markdown } from "@/components/markdown";
import { PracticeQuiz, RescheduleButton } from "@/components/study";

export const dynamic = "force-dynamic";

const STATUS_TEXT = {
  scheduled: "Scheduled",
  unscheduled: "Not scheduled — no test date",
  no_time: "No study time before the test",
} as const;

export default async function StudyPlanPage(props: { params: Promise<{ id: string }> }) {
  const user = await requirePageUser();
  const { id } = await props.params;
  if (!z.uuid().safeParse(id).success) notFound();
  const profile = await getProfile(db(), user.id);
  const tz = profile?.timezone ?? "UTC";
  const plan = await getStudyPlanView(db(), user.id, id);
  if (!plan) notFound();
  const now = new Date();
  const upcoming = plan.schedule.sessions.filter((s) => new Date(s.endsAt) > now);
  const next = upcoming[0];
  const sessionsLeft = upcoming.length;
  const sourceTitle = new Map(plan.sources.map((s) => [s.snapshotId, s.title]));
  const Cites = ({
    refs,
  }: {
    refs: Array<{ snapshotId: string; label: string; excerpt: string }>;
  }) =>
    refs.length ? (
      <ul className="small muted" data-testid="citations">
        {refs.map((r, i) => (
          <li key={i}>
            {r.label} · {sourceTitle.get(r.snapshotId) ?? "source"}: “{r.excerpt}”
          </li>
        ))}
      </ul>
    ) : null;
  return (
    <>
      <Hero
        label="Study pack overview"
        title={plan.title}
        titleTestId="plan-title"
        now={
          sessionsLeft
            ? `${sessionsLeft} session${sessionsLeft === 1 ? "" : "s"} left.`
            : "No sessions left."
        }
        back={{ href: `/study/tests/${plan.testId}`, label: plan.testTitle }}
      >
        {plan.simulated ? <p className="badge mock">mock output</p> : null}
        <p className="hero-lead">
          Version {plan.version},{" "}
          {plan.simulated ? "from the mock provider (no model was called)" : `by ${plan.model}`}
        </p>
        <p className="hero-fact">
          <span>Generated {formatInstant(new Date(plan.createdAt), tz)}</span>
        </p>
      </Hero>

      <div className="split">
        {/* First in the document so a phone still opens on the schedule. */}
        <div className="side">
          <section
            className="card card-quiet stack"
            aria-labelledby="schedule-heading"
            data-testid="schedule"
          >
            <h2 id="schedule-heading">Schedule</h2>
            <p className="small" data-testid="schedule-status">
              <strong>{STATUS_TEXT[plan.schedule.status]}</strong>
              {plan.schedule.note ? ` — ${plan.schedule.note}` : ""}
            </p>
            {plan.schedule.limit ? (
              <p className="small muted">
                No session reaches {formatInstant(new Date(plan.schedule.limit), tz)} (the test).
              </p>
            ) : null}
            {plan.schedule.sessions.length ? (
              <ol className="task-list sessions" data-testid="sessions">
                {plan.schedule.sessions.map((s) => (
                  <li key={s.startsAt} aria-current={s === next ? "step" : undefined}>
                    <strong>
                      {formatInstant(new Date(s.startsAt), tz)}–
                      {formatInstant(new Date(s.endsAt), tz).split(", ").pop()}
                    </strong>{" "}
                    {s.focus} {s === next ? <span className="badge">next</span> : null}
                  </li>
                ))}
              </ol>
            ) : null}
            <RescheduleButton planId={plan.id} />
          </section>
        </div>
        <div>
          <section className="card stack" aria-labelledby="explain-heading">
            <h2 id="explain-heading">Concepts</h2>
            {plan.explanations.map((e) => (
              <article key={e.id} className="entry stack" data-testid="explanation">
                <h3>{e.topic}</h3>
                <div className="markdown">
                  <Markdown text={e.contentMarkdown} />
                </div>
                {e.generatedExamples.length ? (
                  <div className="small">
                    <strong>Generated examples (not from your course material)</strong>
                    <ul>
                      {e.generatedExamples.map((x, i) => (
                        <li key={i}>{x}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                <Cites refs={e.sourceRefs} />
              </article>
            ))}
          </section>

          <section className="card stack" aria-labelledby="cards-heading" data-testid="flashcards">
            <h2 id="cards-heading">
              Flashcards <span className="count">{plan.flashcards.length}</span>
            </h2>
            <div className="task-list">
              {plan.flashcards.map((f) => (
                <details key={f.id}>
                  <summary>{f.front}</summary>
                  <p>{f.back}</p>
                  <Cites refs={f.sourceRefs} />
                </details>
              ))}
            </div>
          </section>

          <section className="card stack" aria-labelledby="quiz-heading">
            <h2 id="quiz-heading">Practice quiz</h2>
            <p className="small muted" data-testid="progress">
              Practice only — not the real test.{" "}
              <strong>
                Answered {plan.progress.answered} of {plan.questions.length},{" "}
                {plan.progress.correct} right
              </strong>
              {plan.progress.missedTopics.length
                ? ` · to review: ${plan.progress.missedTopics.join(", ")}`
                : ""}
              . Your answers stay on this computer.
            </p>
            <PracticeQuiz planId={plan.id} questions={plan.questions} />
          </section>

          {plan.limitations.length ? (
            <section className="card card-quiet small">
              <h2>Limitations</h2>
              <ul>
                {plan.limitations.map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      </div>
    </>
  );
}
