import { listTimeZones } from "@scholar/domain";
import { requirePageUser } from "@/lib/session";
import { loadAccountState } from "@/lib/account-state";
import { TimezoneForm } from "@/components/timezone-form";
import { GoogleTasksConnection } from "@/components/google-tasks-connection";
import { GoogleCallbackNotice } from "@/components/google-callback-notice";
import { CanvasConnection } from "@/components/canvas-connection";
import { FinishOnboardingButton } from "@/components/finish-onboarding-button";

export const dynamic = "force-dynamic";

export default async function OnboardingPage(props: {
  searchParams: Promise<{ google?: string; reason?: string }>;
}) {
  const user = await requirePageUser();
  const state = await loadAccountState(user.id);
  const { profile, activeGoogle } = state;
  const { google, reason } = await props.searchParams;
  const hasSelection = Boolean(activeGoogle?.taskLists.some((l) => l.selected));

  return (
    <>
      <section className="hero hero-full-bleed" aria-label="Setup overview">
        <div className="hero-inner">
          <div className="hero-copy">
            <h1>Set up Scholar AI</h1>
            <p className="hero-subhead">
              Connect what you need, choose what to import, and keep control of every action.
            </p>
          </div>
        </div>
      </section>
      <GoogleCallbackNotice google={google} reason={reason} />
      <div className="split">
        <ol className="steps">
          <li>
            <section className="card" aria-labelledby="tz-heading">
              <h2 id="tz-heading">Your timezone</h2>
              <p className="small muted">
                Used to decide what is due “today”. Google Tasks due dates are calendar dates and
                are never shifted by timezone.
              </p>
              <TimezoneForm current={profile.timezone} zones={listTimeZones([profile.timezone])} />
            </section>
          </li>
          <li aria-current={hasSelection ? undefined : "step"}>
            <section className="card" aria-labelledby="gt-heading">
              <h2 id="gt-heading">Connect Google Tasks</h2>
              <GoogleTasksConnection state={state} returnTo="/onboarding" showDisconnect={false} />
            </section>
          </li>
          <li>
            <section className="card" aria-labelledby="canvas-heading">
              <h2 id="canvas-heading">Canvas (optional)</h2>
              <CanvasConnection state={state} returnTo="/onboarding" showDisconnect={false} />
            </section>
          </li>
        </ol>
        <div className="side">
          <section className="card card-quiet" aria-labelledby="autonomy-heading">
            <h2 id="autonomy-heading">What Scholar AI may do on its own</h2>
            <ul className="small muted">
              <li>
                Read your selected task lists in the background (every ~15 minutes, or when you
                press Sync).
              </li>
              <li>
                AI assistance and any change to Google Tasks always need your explicit, per-action
                approval.
              </li>
              <li>
                Scholar AI never submits Canvas work, takes quizzes, or marks tasks complete by
                itself.
              </li>
              <li>
                No coursework is sent to an AI provider in this build; you will be asked first when
                that feature exists.
              </li>
            </ul>
          </section>
        </div>
      </div>
      <div className="row steps-end">
        <FinishOnboardingButton disabled={!hasSelection} />
        {!hasSelection ? (
          <span className="small muted">Select at least one task list to continue.</span>
        ) : null}
      </div>
    </>
  );
}
