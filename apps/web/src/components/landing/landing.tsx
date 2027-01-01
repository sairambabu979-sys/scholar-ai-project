"use client";

import gsap from "gsap";
import Link from "next/link";
import { useEffect, useRef } from "react";
import { NAV_LINKS } from "@/components/nav-links";
import { SchoolLogo } from "@/components/school-logo";
import { Sky, wantsCalm } from "@/components/sky/sky";
import s from "./landing.module.css";

const HEADLINE = ["Your classes,", "underlined."] as const;

function Line({ text, className }: { text: string; className?: string }) {
  return (
    <span className={`${s.line} ${className}`} aria-hidden="true">
      {[...text].map((char, i) => (
        <span key={i} className={s.char}>
          {char}
        </span>
      ))}
    </span>
  );
}

/** The front page for someone who is signed out: one screen, and the way in. */
export function Landing({ schoolYear }: { schoolYear: string }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const introRef = useRef<gsap.Context | null>(null);

  useEffect(() => () => introRef.current?.revert(), []);

  /** Brings in the words, timed from the moment the pages start to arrive. */
  function play() {
    introRef.current = gsap.context(() => {
      const all = (name: string) => gsap.utils.toArray<HTMLElement>(`[data-reveal="${name}"]`);
      const later = ["nav", "lead", "foot", "text", "cta"].flatMap(all);
      const chars = gsap.utils.toArray<HTMLElement>(`.${s.char}`);

      if (wantsCalm()) {
        gsap.to([...later, ...chars], { opacity: 1, duration: 0.4, ease: "power1.out" });
        return;
      }

      const blurIn = (px: number, duration: number): [gsap.TweenVars, gsap.TweenVars] => [
        { opacity: 0, filter: `blur(${px}px)` },
        // A leftover blur(0px) would stop the glass inside from blurring what is behind it.
        { opacity: 1, filter: "blur(0px)", duration, ease: "power2.out", clearProps: "filter" },
      ];
      const tl = gsap.timeline();
      tl.fromTo(all("nav"), ...blurIn(8, 0.5), 1);
      for (const line of gsap.utils.toArray<HTMLElement>(`.${s.line}`)) {
        tl.fromTo(
          line.children,
          { opacity: 0, filter: "blur(18px)", xPercent: -30 },
          {
            opacity: 1,
            filter: "blur(0px)",
            xPercent: 0,
            duration: 0.8,
            ease: "power2.out",
            stagger: 0.035,
            clearProps: "filter,transform",
          },
          1.3,
        );
      }
      tl.fromTo(all("lead"), ...blurIn(10, 0.6), 2.1)
        .fromTo(all("foot"), ...blurIn(10, 0.6), 2.5)
        .fromTo(all("text"), ...blurIn(10, 0.6), 2.7)
        .fromTo(all("cta"), ...blurIn(10, 0.6), 2.85);
    }, rootRef.current!);
  }

  return (
    <main id="main" className={s.hero} data-landing>
      <div ref={rootRef} className={s.stage}>
        <Sky always onArrive={play} />

        <header className={s.top} data-reveal="nav">
          <Link href="/" className={s.brand}>
            <SchoolLogo />
            Scholar AI
          </Link>
          <nav className={`glass ${s.pill}`} aria-label="Main">
            {NAV_LINKS.map(({ href, label }) => (
              <Link key={href} href={href} className={s.link} prefetch={false}>
                {label}
              </Link>
            ))}
          </nav>
          <Link href="/sign-in" className={`glass ${s.signIn}`}>
            Sign in
          </Link>
        </header>

        <div className={s.opening}>
          <h1 className={s.headline} aria-label={HEADLINE.join(" ")}>
            <Line text={HEADLINE[0]} className={s.serif} />
            <Line text={HEADLINE[1]} className={s.sans} />
          </h1>
          <p className={s.lead} data-reveal="lead">
            Scholar AI reads your Google Tasks and Canvas, then shows what’s due and helps you get
            ready for tests.
          </p>
        </div>

        <div className={s.action}>
          <p data-reveal="text">
            You approve every AI request before it’s sent, and nothing is ever submitted for you.
          </p>
          <Link href="/dashboard" className={s.cta} data-reveal="cta" prefetch={false}>
            See what’s due
          </Link>
        </div>

        <div className={s.foot} data-reveal="foot">
          <p>
            <span className={s.dot}>
              <svg viewBox="0 0 18 18" aria-hidden="true">
                <path d="m3.2 14.8 1-3.7 7.6-7.6a1.4 1.4 0 0 1 2 0l.7.7a1.4 1.4 0 0 1 0 2l-7.6 7.6zM10.4 4.9l2.7 2.7" />
              </svg>
            </span>
            <span className={s.withMouse}>Move across the pages to mark them up</span>
            <span className={s.withTouch}>Runs only on your computer</span>
          </p>
          <p>{schoolYear}</p>
        </div>
      </div>
    </main>
  );
}
