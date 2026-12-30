import Link from "next/link";
import { ProceduralBackground } from "@/components/procedural-background";

/** A wrong address, or a task, test or study pack that is gone (or was never this student's). */
export default function NotFound() {
  return (
    <main id="main" className="sign-in-main">
      <ProceduralBackground />
      <section className="hero hero-full-bleed sign-in-hero" aria-label="Page not found">
        <div className="hero-inner">
          <div className="hero-copy">
            <p className="brand sign-in-brand">
              <span className="brand-mark" aria-hidden="true">
                S
              </span>
              <strong>Scholar AI</strong>
            </p>
            <h1>Page not found</h1>
            <p className="hero-subhead">
              The link may be wrong, or the page may have been removed.
            </p>
          </div>
        </div>
      </section>
      <div className="sign-in-shell">
        <Link className="button" href="/dashboard">
          Go to dashboard
        </Link>
      </div>
    </main>
  );
}
