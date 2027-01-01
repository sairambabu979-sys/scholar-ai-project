import Link from "next/link";
import { redirect } from "next/navigation";
import { listDashboardTasks } from "@scholar/db";
import {
  formatDateOnly,
  effectiveDeadline,
  groupByBucket,
  todayInTimeZone,
  type DashboardBucket,
} from "@scholar/domain";
import { requirePageUser } from "@/lib/session";
import { loadAccountState } from "@/lib/account-state";
import { db } from "@/lib/db";
import { Hero } from "@/components/hero";
import { SyncButton } from "@/components/sync-button";
import { SyncStatus } from "@/components/sync-status";
import { type DashboardTask } from "@/components/task-item";
import { DashboardBuckets } from "@/components/dashboard-buckets";

export const dynamic = "force-dynamic";

const SECTIONS: Array<{ key: DashboardBucket; title: string; empty: string }> = [
  { key: "overdue", title: "Overdue", empty: "Nothing overdue." },
  { key: "today", title: "Today", empty: "Nothing due today." },
  { key: "upcoming", title: "Next 7 days", empty: "Nothing due in the next week." },
  { key: "later", title: "Later", empty: "Nothing scheduled further out." },
  { key: "no_date", title: "No due date", empty: "Every open task has a date." },
  { key: "completed", title: "Completed", empty: "No completed tasks yet." },
];

export default async function DashboardPage() {
  const user = await requirePageUser();
  const state = await loadAccountState(user.id);
  if (!state.profile.preference.onboardingCompletedAt && !state.activeGoogle)
    redirect("/onboarding");

  const tz = state.profile.timezone;
  const today = todayInTimeZone(state.now, tz);
  const tasks: DashboardTask[] = (await listDashboardTasks(db(), user.id)).map((t) => {
    const deadline = effectiveDeadline(
      {
        manualDueAt: t.manualContext?.dueAt,
        manualDueDate: t.manualContext?.dueDate,
        canvasDueAt: t.link?.assignment.available ? t.link.assignment.dueAt : null,
        googleDueDate: t.dueDate,
      },
      tz,
    );
    return { ...t, deadline, dueDate: deadline?.date ?? null };
  });
  const groups = groupByBucket(tasks, today);
  const g = state.activeGoogle;

  const overdueCount = groups.overdue.length;
  const todayCount = groups.today.length;
  const upcomingCount = groups.upcoming.length;
  const headline = overdueCount
    ? `${overdueCount} overdue.`
    : todayCount
      ? `${todayCount} due today.`
      : upcomingCount
        ? `${upcomingCount} due soon.`
        : "All clear.";

  return (
    <>
      <Hero label="Dashboard overview" title="Dashboard" now={headline}>
        <p className="hero-lead">
          <strong>{todayCount} due today</strong>, {upcomingCount} more in the next 7 days
        </p>
        <p className="hero-fact" data-testid="today-line">
          <strong>{formatDateOnly(today)}</strong>
          <span>Timezone: {tz}</span>
        </p>
      </Hero>
      <DashboardBuckets sections={SECTIONS} groups={groups} today={today} timeZone={tz}>
        <section className="sync-strip" aria-labelledby="sync-heading">
          <h2 id="sync-heading">Task sync</h2>
          {g ? (
            <>
              <SyncStatus
                timezone={tz}
                mode={g.mode}
                status={g.status}
                freshness={g.freshness}
                lastAttemptAt={g.lastAttemptAt}
                lastSuccessAt={g.lastSuccessAt}
                lastErrorCode={g.lastErrorCode}
                activeJobStatus={g.activeJob?.status ?? null}
              />
              {g.status === "active" ? <SyncButton integrationId={g.id} /> : null}
              {g.taskLists.every((l) => !l.selected) ? (
                <p className="notice">
                  No task lists selected. <Link href="/onboarding">Choose lists</Link> to import
                  tasks.
                </p>
              ) : null}
            </>
          ) : (
            <>
              <p>Google Tasks is not connected.</p>
              <Link className="button" href="/onboarding">
                Set it up
              </Link>
            </>
          )}
        </section>
      </DashboardBuckets>
      <p className="small muted">
        Open a task to link its Canvas assignment, add details by hand or ask for AI help. Study
        packs are under Test prep. Nothing is sent to an AI provider until you approve a specific
        request, and Scholar AI never changes your Google Tasks or submits Canvas work.
      </p>
    </>
  );
}
