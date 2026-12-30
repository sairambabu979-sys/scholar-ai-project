"use client";
import { useEffect, useState } from "react";
import { ProceduralBackground } from "@/components/procedural-background";

const PAGE_FAILED = {
  title: "This page couldn't load",
  summary: "Something went wrong while opening it.",
  step: "Load it again",
  detail: "It may have been a one-time problem, so try again first.",
};

const DATABASE_DOWN = {
  title: "Can't reach the database",
  summary: "Scholar AI keeps your tasks in a database on this computer, and it isn't answering.",
  step: "Open Docker Desktop",
  detail: "The database runs inside it and starts with it. Wait a few seconds, then try again.",
};

/**
 * Shown when a page fails to load. Production hides the reason from the browser, so ask the health
 * check whether it was the database, which is off whenever Docker Desktop is closed.
 */
export default function ErrorPage({ retry }: { retry: () => void }) {
  const [message, setMessage] = useState(PAGE_FAILED);

  useEffect(() => {
    fetch("/api/health", { cache: "no-store" })
      .then((res) => res.json())
      .then((health: { database: string }) => {
        if (health.database === "error") setMessage(DATABASE_DOWN);
      })
      .catch(() => undefined); // No answer: the general message still holds.
  }, []);

  return (
    <main id="main" className="sign-in-main">
      <ProceduralBackground />
      <section className="hero hero-full-bleed sign-in-hero" aria-label="Problem">
        <div className="hero-inner">
          <div className="hero-copy">
            <p className="brand sign-in-brand">
              <span className="brand-mark" aria-hidden="true">
                S
              </span>
              <strong>Scholar AI</strong>
            </p>
            <h1>{message.title}</h1>
            <p className="hero-subhead">{message.summary}</p>
          </div>
        </div>
      </section>
      <div className="sign-in-shell">
        <section className="card stack">
          <div role="alert">
            <h2>{message.step}</h2>
            <p>{message.detail}</p>
          </div>
          <button type="button" onClick={() => retry()}>
            Try again
          </button>
          <p className="small muted">
            Still not working? Run <code>npm run doctor</code> in the project folder. It names the
            problem and the fix.
          </p>
        </section>
      </div>
    </main>
  );
}
