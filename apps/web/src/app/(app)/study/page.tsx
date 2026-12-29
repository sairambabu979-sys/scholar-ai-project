import Link from "next/link";
import { getProfile, listOwnedCourses } from "@scholar/db";
import { listTestCandidates, listTests } from "@scholar/services";
import { requirePageUser } from "@/lib/session";
import { db } from "@/lib/db";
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
  const [tests, candidates, courses] = await Promise.all([
    listTests(db(), user.id, tz),
    listTestCandidates(db(), { userId: user.id, now: new Date(), timeZone: tz }),
    listOwnedCourses(db(), user.id),
  ]);
  const courseOptions = courses
    .filter((c) => c.available)
    .map((c) => ({ id: c.id, label: [c.courseCode, c.name].filter(Boolean).join(" — ") }));
  return (
    <>
      <h1>Test prep</h1>
      <p className="small muted">
        Confirm a test, choose the course material to study from, and approve a study pack:
        explanations that cite your material, flashcards, a practice quiz, and a schedule that never
        reaches the test. Nothing is sent to an AI provider until you approve a request.
      </p>
      <section className="card stack" aria-labelledby="tests-heading" data-testid="tests">
        <h2 id="tests-heading">Your tests</h2>
        {tests.length === 0 ? <p className="muted">No confirmed tests yet.</p> : null}
        <ul>
          {tests.map((t) => (
            <li key={t.id}>
              <Link href={`/study/tests/${t.id}`}>{t.title}</Link> · {t.dateLabel}
              {t.course ? ` · ${t.course.name}` : ""} · {t.plans.length} study pack(s)
            </li>
          ))}
        </ul>
      </section>
      <section className="card stack" aria-labelledby="cand-heading" data-testid="candidates">
        <h2 id="cand-heading">Suggested tests</h2>
        <p className="small muted">
          Found in Canvas quizzes and calendar events, and Google tasks that mention a test, exam,
          quiz or midterm. These are only suggestions: check the date before confirming.
        </p>
        {candidates.length === 0 ? <p className="muted">No suggestions right now.</p> : null}
        {candidates.map((c) => (
          <details key={`${c.source}:${c.sourceId}`} data-testid="candidate">
            <summary>
              {c.title} · {c.dateLabel} · {SOURCE_LABEL[c.source]}
              {c.courseName ? ` · ${c.courseName}` : ""}
            </summary>
            <p className="small muted">{c.why}</p>
            <ConfirmTestForm candidate={c} courses={courseOptions} timeZone={tz} />
          </details>
        ))}
      </section>
      <section className="card stack" aria-labelledby="manual-heading">
        <h2 id="manual-heading">Add a test yourself</h2>
        <ConfirmTestForm candidate={null} courses={courseOptions} timeZone={tz} />
      </section>
    </>
  );
}
