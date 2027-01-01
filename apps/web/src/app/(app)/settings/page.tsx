import { requirePageUser } from "@/lib/session";
import { loadAccountState } from "@/lib/account-state";
import { Hero } from "@/components/hero";
import { TimezoneForm } from "@/components/timezone-form";
import { GoogleTasksConnection } from "@/components/google-tasks-connection";
import { CanvasConnection } from "@/components/canvas-connection";
import { DisconnectNotice, GoogleCallbackNotice } from "@/components/google-callback-notice";
import { AiSettings } from "@/components/ai-settings";
import { CourseModes } from "@/components/course-modes";
import { AvailabilityForm } from "@/components/study";
import { listTimeZones, parseAvailability } from "@scholar/domain";
import { listOwnedCourses } from "@scholar/db";
import { AI_DATA_USE_NOTICE, budgetStatus, hasAiConsent } from "@scholar/services";
import { db } from "@/lib/db";
import { aiAvailability } from "@/lib/services";

export const dynamic = "force-dynamic";

export default async function SettingsPage(props: {
  searchParams: Promise<{
    google?: string;
    reason?: string;
    disconnected?: string;
  }>;
}) {
  const user = await requirePageUser();
  const state = await loadAccountState(user.id);
  const { google, reason, disconnected } = await props.searchParams;
  const ai = aiAvailability();
  const deploymentLimitUsd = ai.available ? ai.plan.dailyLimitUsd : ai.dailyLimitUsd;
  const [consent, budget, pref, courses] = await Promise.all([
    hasAiConsent(db(), user.id),
    budgetStatus(db(), { userId: user.id, now: new Date(), deploymentLimitUsd }),
    db().preference.findUnique({
      where: { userId: user.id },
      select: { aiDailyLimitUsd: true, noCourseMode: true, studyAvailability: true },
    }),
    listOwnedCourses(db(), user.id),
  ]);
  const connected = [state.activeGoogle, state.activeCanvas].filter(
    (i) => i?.status === "active",
  ).length;
  const parsedAvailability = parseAvailability(pref?.studyAvailability ?? null);
  const availability = parsedAvailability.ok ? parsedAvailability.availability : {};
  return (
    <>
      <Hero
        label="Settings overview"
        title="Settings"
        now={connected ? `${connected} connected.` : "Not connected."}
      >
        <p className="hero-lead">
          Manage your account, connections, AI mode, and study preferences.
        </p>
        <p className="hero-fact">
          <strong>{state.profile.name}</strong>
          <span>{state.profile.email}</span>
        </p>
      </Hero>
      <GoogleCallbackNotice google={google} reason={reason} />
      <DisconnectNotice outcome={disconnected} />
      <section className="settings-group" aria-labelledby="profile-heading">
        <h2 id="profile-heading">Profile</h2>
        <div className="card">
          <TimezoneForm
            current={state.profile.timezone}
            zones={listTimeZones([state.profile.timezone])}
          />
        </div>
      </section>
      <section className="settings-group" aria-labelledby="connections-heading">
        <h2 id="connections-heading">Connections</h2>
        <div>
          <section className="card" aria-labelledby="conn-heading">
            <h3 id="conn-heading">Google Tasks connection</h3>
            <GoogleTasksConnection state={state} returnTo="/settings" showDisconnect />
          </section>
          <section className="card" aria-labelledby="canvas-settings-heading">
            <h3 id="canvas-settings-heading">Canvas connection</h3>
            <CanvasConnection state={state} returnTo="/settings" showDisconnect />
          </section>
        </div>
      </section>
      <section className="settings-group" aria-labelledby="ai-group-heading">
        <h2 id="ai-group-heading">AI</h2>
        <div>
          <section className="card" aria-labelledby="ai-settings-heading">
            <h3 id="ai-settings-heading">AI assistance</h3>
            <p className="small muted">
              {ai.available
                ? ai.plan.simulated
                  ? "Mock mode: a labelled mock provider produces synthetic output; no AI model is called."
                  : `Provider: ${ai.plan.providerId} · model ${ai.plan.model}. Every request needs your approval.`
                : ai.message}
            </p>
            <AiSettings
              consent={consent}
              notice={AI_DATA_USE_NOTICE}
              limitUsd={pref?.aiDailyLimitUsd == null ? null : Number(pref.aiDailyLimitUsd)}
              deploymentLimitUsd={deploymentLimitUsd}
              spentUsd={budget.userSpentUsd}
              remainingUsd={budget.remainingUsd}
            />
          </section>
          <section className="card" aria-labelledby="modes-heading">
            <h3 id="modes-heading">Course AI modes</h3>
            <CourseModes
              courses={courses
                .filter((c) => c.available)
                .map((c) => ({
                  id: c.id,
                  label: [c.courseCode, c.name].filter(Boolean).join(" — "),
                  mode: c.mode,
                  mock: c.integration.mode === "mock",
                }))}
              noCourseMode={pref?.noCourseMode ?? "outline_only"}
            />
          </section>
        </div>
      </section>
      <section className="settings-group" aria-labelledby="availability-heading">
        <h2 id="availability-heading">Weekly study availability</h2>
        <div className="card">
          <AvailabilityForm availability={availability} />
        </div>
      </section>
      <section className="settings-group" aria-labelledby="data-heading">
        <h2 id="data-heading">Your data</h2>
        <div className="card card-quiet">
          <p className="small muted">
            Everything stays in your local database. Disconnecting above erases stored Google
            credentials immediately, asks Google to revoke them, and can delete imported tasks. Your
            Canvas token lives only in <code>.env.local</code>; remove it there.
          </p>
        </div>
      </section>
    </>
  );
}
