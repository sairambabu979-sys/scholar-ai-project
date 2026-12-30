import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { getProfile } from "@scholar/db";
import { AI_DATA_USE_NOTICE, getTestDetail, hasAiConsent } from "@scholar/services";
import { requirePageUser } from "@/lib/session";
import { db } from "@/lib/db";
import { aiAvailability } from "@/lib/services";
import { EditTestForm, StudyRequestForm } from "@/components/study";
import { AutoRefresh, ConsentForm, ProposalCard } from "@/components/assistance-panel";

export const dynamic = "force-dynamic";

export default async function TestPage(props: { params: Promise<{ id: string }> }) {
  const user = await requirePageUser();
  const { id } = await props.params;
  if (!z.uuid().safeParse(id).success) notFound();
  const profile = await getProfile(db(), user.id);
  const tz = profile?.timezone ?? "UTC";
  const detail = await getTestDetail(db(), { userId: user.id, testId: id, timeZone: tz });
  if (!detail) notFound();
  const { test, material, proposals } = detail;
  const ai = aiAvailability();
  const consent = await hasAiConsent(db(), user.id);
  const inFlight = proposals.some((p) => p.status === "approved" || p.status === "executing");
  return (
    <>
      <AutoRefresh active={inFlight} />
      <section className="hero hero-full-bleed" aria-label="Test overview">
        <div className="hero-inner">
          <div className="hero-copy">
            <p className="small hero-back">
              <Link href="/study">← Test prep</Link>
            </p>
            <h1 data-testid="test-title">{test.title}</h1>
            <p className="hero-subhead">{test.course ? test.course.name : "No course"}</p>
          </div>
          <p className="hero-fact" data-testid="test-date">
            <span className="hero-fact-label">Test date</span>
            <strong>{test.dateLabel}</strong>
            {test.topics.length ? <span>Topics: {test.topics.join(", ")}</span> : null}
          </p>
        </div>
      </section>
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
