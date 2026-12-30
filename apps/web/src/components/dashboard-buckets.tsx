"use client";

import { useState } from "react";
import { TaskItem, type DashboardTask } from "@/components/task-item";
import type { DashboardBucket, DateOnly } from "@scholar/domain";

type Section = { key: DashboardBucket; title: string; empty: string };

const LIMIT_OPTIONS = [
  { value: "3", label: "3" },
  { value: "5", label: "5" },
  { value: "10", label: "10" },
  { value: "all", label: "All" },
] as const;

type LimitValue = (typeof LIMIT_OPTIONS)[number]["value"];

/** What needs doing leads in the main column; everything else supports it in the side column. */
const LEADS: DashboardBucket[] = ["overdue", "today", "upcoming"];

export function DashboardBuckets(props: {
  sections: Section[];
  groups: Record<DashboardBucket, DashboardTask[]>;
  today: DateOnly;
  timeZone: string;
  children: React.ReactNode;
}) {
  const [limit, setLimit] = useState<LimitValue>("5");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  function maxFor(limitValue: LimitValue, total: number) {
    if (limitValue === "all") return total;
    return Number(limitValue);
  }

  function bucket(s: Section) {
    const items = props.groups[s.key] ?? [];
    const cap = maxFor(limit, items.length);
    const isExpanded = expanded[s.key] === true;
    const visible = isExpanded ? items : items.slice(0, cap);
    const remaining = Math.max(0, items.length - visible.length);
    return (
      <section
        key={s.key}
        className={`card bucket-card bucket-${s.key}${LEADS.includes(s.key) ? "" : " card-quiet"}`}
        aria-labelledby={`h-${s.key}`}
        data-testid={`bucket-${s.key}`}
        data-empty={items.length === 0 || undefined}
      >
        <details className="fold" open>
          <summary>
            <h2 id={`h-${s.key}`}>
              {s.title} <span className="count">{items.length}</span>
            </h2>
          </summary>
          <div id={`bucket-body-${s.key}`}>
            {items.length === 0 ? (
              <p className="muted small">{s.empty}</p>
            ) : (
              <>
                <ul className="task-list">
                  {visible.map((t) => (
                    <TaskItem key={t.id} task={t} today={props.today} timeZone={props.timeZone} />
                  ))}
                </ul>
                {items.length > cap ? (
                  <button
                    type="button"
                    className="secondary show-more-btn"
                    onClick={() => setExpanded((prev) => ({ ...prev, [s.key]: !isExpanded }))}
                    aria-expanded={isExpanded}
                    aria-controls={`bucket-body-${s.key}`}
                  >
                    {isExpanded ? "Show less" : `Show ${remaining} more`}
                  </button>
                ) : null}
              </>
            )}
          </div>
        </details>
      </section>
    );
  }

  return (
    <>
      <div className="card card-quiet dashboard-toolbar">
        {props.children}
        <label className="bg-control" htmlFor="tasks-per-section">
          <span className="bg-control-label">Tasks per section</span>
          <select
            id="tasks-per-section"
            className="bg-control-select"
            value={limit}
            onChange={(e) => {
              setLimit(e.target.value as LimitValue);
              setExpanded({});
            }}
          >
            {LIMIT_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="split">
        <div>{props.sections.filter((s) => LEADS.includes(s.key)).map(bucket)}</div>
        <div className="side">
          {props.sections.filter((s) => !LEADS.includes(s.key)).map(bucket)}
        </div>
      </div>
    </>
  );
}
