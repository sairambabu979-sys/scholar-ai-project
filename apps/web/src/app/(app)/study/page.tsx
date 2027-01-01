import Link from "next/link";
import { getProfile, listOwnedCourses } from "@scholar/db";
import { todayInTimeZone } from "@scholar/domain";
import { listTestCandidates, listTests } from "@scholar/services";
import { requirePageUser } from "@/lib/session";
import { db } from "@/lib/db";
import { testDay } from "@/lib/when";
import { Hero } from "@/components/hero";
import { ConfirmTestForm } from "@/components/study";

export const dynamic = "force-dynamic";

const SOURCE_LABEL: Record<string, string> = {
  canvas_quiz: "Canvas quiz",
  calendar_event: "Canvas calendar",
  google_task: "Google Tasks",
  manual: "Added by you",
};

export default async function StudyPage() {
  const user = await requirePageUser();
  const profile = await getProfile(db(), user.id);
  const tz = profile?.timezone ?? "UTC";
  const now = new Date();
  const [confirmed, candidates, courses] = await Promise.all([
    listTests(db(), user.id, tz),
    listTestCandidates(db(), { userId: user.id, now, timeZone: tz }),
    listOwnedCourses(db(), user.id),
  ]);
  // The next test leads; undated ones follow and finished ones come last.
  const today = todayInTimeZone(now, tz);
  const tests = confirmed
    .map((t) => {
      const day = testDay(t.date, tz);
      return { ...t, day, past: day !== null && day < today };
    })
    .sort(
      (a, b) => Number(a.past) - Number(b.past) || (a.day ?? "9999").localeCompare(b.day ?? "9999"),
    );
  const next = tests.find((t) => t.day && !t.past);
  const ahead = tests.filter((t) => !t.past).length;
  const courseOptions = courses
    .filter((c) => c.available)
    .map((c) => ({ id: c.id, label: [c.courseCode, c.name].filter(Boolean).join(" — ") }));
  return (
    <>
      <Hero
        label="Test prep overview"
        title="Test prep"
        now={
          ahead
            ? `${ahead} test${ahead === 1 ? "" : "s"} ahead.`
            : tests.length
              ? "None ahead."
              : "No tests yet."
        }
      >
        <p className="hero-lead">
          Confirm a test, pick course material, and approve a study pack only when you’re ready.
        </p>
        {next ? (
          <p className="hero-fact">
            <span>Next test</span>
            <strong>{next.title}</strong>
            <span>{next.dateLabel}</span>
          </p>
        ) : null}
      </Hero>
      <div className="split">
        <div>
          <section className="card stack" aria-labelledby="tests-heading" data-testid="tests">
            <h2 id="tests-heading">Your tests</h2>
            {tests.length === 0 ? <p className="muted">No confirmed tests yet.</p> : null}
            <ul className="task-list">
              {tests.map((t) => (
                <li key={t.id} className="task-item" data-past={t.past || undefined}>
                  <div className="task-title">
                    <Link href={`/study/tests/${t.id}`}>{t.title}</Link>
                  </div>
                  <div className="task-due" data-tone={t.past ? "none" : undefined}>
                    <strong>{t.dateLabel}</strong> {t.past ? "past" : null}
                  </div>
                  <div className="small muted">
                    {t.course ? `${t.course.name} · ` : ""}
                    {t.plans.length} study pack(s)
                  </div>
                </li>
              ))}
            </ul>
          </section>
          <section className="card stack" aria-labelledby="cand-heading" data-testid="candidates">
            <h2 id="cand-heading">Suggested tests</h2>
            <p className="small muted">
              Found in Canvas quizzes and calendar events, and Google tasks that mention a test,
              exam, quiz or midterm. These are only suggestions: check the date before confirming.
            </p>
            {candidates.length === 0 ? <p className="muted">No suggestions right now.</p> : null}
            <div className="task-list">
              {candidates.map((c) => (
                <details key={`${c.source}:${c.sourceId}`} data-testid="candidate">
                  <summary>
                    {c.title}{" "}
                    <span className="small muted">
                      {c.dateLabel} · {SOURCE_LABEL[c.source]}
                      {c.courseName ? ` · ${c.courseName}` : ""}
                    </span>
                  </summary>
                  <p className="small muted">{c.why}</p>
                  <ConfirmTestForm candidate={c} courses={courseOptions} timeZone={tz} />
                </details>
              ))}
            </div>
          </section>
        </div>
        <div className="side">
          <section className="card card-quiet stack" aria-labelledby="manual-heading">
            <h2 id="manual-heading">Add a test yourself</h2>
            <ConfirmTestForm candidate={null} courses={courseOptions} timeZone={tz} />
          </section>
          <section className="card card-quiet">
            <h2>How it works</h2>
            <p className="muted small">
              Explanations cite your material, flashcards and practice questions are generated for
              study, and the schedule never reaches the test.
            </p>
          </section>
        </div>
      </div>
    </>
  );
}
