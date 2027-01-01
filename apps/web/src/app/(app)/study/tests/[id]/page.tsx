import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { getProfile } from "@scholar/db";
import { daysBetween, todayInTimeZone } from "@scholar/domain";
import { AI_DATA_USE_NOTICE, getTestDetail, hasAiConsent } from "@scholar/services";
import { requirePageUser } from "@/lib/session";
import { db } from "@/lib/db";
import { aiAvailability } from "@/lib/services";
import { testDay } from "@/lib/when";
import { Hero } from "@/components/hero";
import { EditTestForm, StudyRequestForm } from "@/components/study";
import { AutoRefresh, ConsentForm, ProposalCard } from "@/components/assistance-panel";

export const dynamic = "force-dynamic";

function countdown(days: number | null): string {
  if (days === null) return "No date yet.";
  if (days < 0) return "It’s over.";
  if (days === 0) return "It’s today.";
  return days === 1 ? "Tomorrow." : `In ${days} days.`;
}

export default async function TestPage(props: { params: Promise<{ id: string }> }) {
  const user = await requirePageUser();
  const { id } = await props.params;
  if (!z.uuid().safeParse(id).success) notFound();
  const profile = await getProfile(db(), user.id);
  const tz = profile?.timezone ?? "UTC";
  const detail = await getTestDetail(db(), { userId: user.id, testId: id, timeZone: tz });
  if (!detail) notFound();
  const { test, material, proposals } = detail;
  const day = testDay(test.date, tz);
  const ai = aiAvailability();
  const consent = await hasAiConsent(db(), user.id);
  const inFlight = proposals.some((p) => p.status === "approved" || p.status === "executing");
  return (
    <>
      <AutoRefresh active={inFlight} />
      <Hero
        label="Test overview"
        title={test.title}
        titleTestId="test-title"
        now={countdown(day === null ? null : daysBetween(todayInTimeZone(new Date(), tz), day))}
        back={{ href: "/study", label: "Test prep" }}
      >
        <p className="hero-lead">{test.course ? test.course.name : "No course"}</p>
        <p className="hero-fact" data-testid="test-date">
          <strong>{test.dateLabel}</strong>
          {test.topics.length ? <span>Topics: {test.topics.join(", ")}</span> : null}
        </p>
      </Hero>
      <div className="split">
        <section className="card stack" aria-labelledby="pack-heading" data-testid="study-panel">
          <h2 id="pack-heading">
            Study pack{" "}
            {ai.available && ai.plan.simulated ? (
              <span className="badge mock" data-testid="ai-mode">
                Mock AI — synthetic output, no model is called
              </span>
            ) : null}
          </h2>
          <p className="small muted">
            Course modes do not apply to test prep. The pack holds study material and new practice
            questions — never answers to the real test.
          </p>
          {test.plans.length > 0 ? (
            <div className="entry" data-testid="plans">
              <h3>Saved study packs</h3>
              <ul className="task-list">
                {test.plans.map((p) => (
                  <li key={p.id} className="task-item">
                    <div className="task-title">
                      <Link href={`/study/plans/${p.id}`}>Version {p.version}</Link>
                    </div>
                    <div className="task-due">schedule: {p.scheduleStatus.replace("_", " ")}</div>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {!ai.available ? <p className="notice">{ai.message}</p> : null}
          {!consent ? <ConsentForm notice={AI_DATA_USE_NOTICE} /> : null}
          {ai.available ? <StudyRequestForm testId={test.id} material={material} /> : null}
          {proposals.length > 0 ? (
            <div className="entry stack" data-testid="proposals">
              <h3>Requests</h3>
              {proposals.map((p) => (
                <ProposalCard key={p.id} proposal={p} consent={consent} />
              ))}
            </div>
          ) : null}
        </section>
        <div className="side">
          <section className="card card-quiet stack" aria-labelledby="details-heading">
            <h2 id="details-heading">Test details</h2>
            <EditTestForm testId={test.id} date={test.date} topics={test.topics} timeZone={tz} />
          </section>
        </div>
      </div>
    </>
  );
}
