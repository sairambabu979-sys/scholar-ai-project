"use client";

import gsap from "gsap";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { sans, serif } from "@/app/fonts";
import { NAV_LINKS } from "@/components/nav-links";
import { SchoolLogo } from "@/components/school-logo";
import { Cursor } from "./cursor";
import { loadImages } from "./load-images";
import { PagesCanvas, type Pages, type View } from "./pages-canvas";
import markedPages from "./pages-marked.webp";
import plainPages from "./pages-plain.webp";
import s from "./landing.module.css";

const START_ZOOM = 2.6;
const START_BLOCK_LOG2 = 6; // 64px blocks
/** The counter holds here until the images and fonts are really ready. */
const LOADING_SHARE = 0.9;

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
  const numberRef = useRef<HTMLSpanElement>(null);
  const view = useRef<View>({ zoom: START_ZOOM, pixel: 2 ** START_BLOCK_LOG2 });
  const [pages, setPages] = useState<Pages | null>(null);

  useEffect(() => {
    const root = rootRef.current!;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const aborter = new AbortController();
    const shown = { value: 0 };
    const ctx = gsap.context(() => {}, root);

    const paint = () => {
      numberRef.current!.textContent = String(Math.round(shown.value * 100)).padStart(2, "0");
    };
    paint();
    Object.assign(
      view.current,
      calm ? { zoom: 1, pixel: 1 } : { zoom: START_ZOOM, pixel: 2 ** START_BLOCK_LOG2 },
    );

    let follow: ReturnType<typeof gsap.quickTo> | undefined;
    ctx.add(() => {
      follow = gsap.quickTo(shown, "value", {
        duration: 0.4,
        ease: "power1.out",
        onUpdate: paint,
      });
    });

    function play() {
      const all = (name: string) => gsap.utils.toArray<HTMLElement>(`[data-reveal="${name}"]`);
      const later = ["nav", "lead", "foot", "text", "cta"].flatMap(all);
      const chars = gsap.utils.toArray<HTMLElement>(`.${s.char}`);

      if (calm) {
        gsap.to([...later, ...chars], { opacity: 1, duration: 0.4, ease: "power1.out" });
        return;
      }

      follow?.tween.kill();
      const block = { log2: START_BLOCK_LOG2 };
      const blurIn = (px: number, duration: number): [gsap.TweenVars, gsap.TweenVars] => [
        { opacity: 0, filter: `blur(${px}px)` },
        // A leftover blur(0px) would stop the glass inside from blurring what is behind it.
        { opacity: 1, filter: "blur(0px)", duration, ease: "power2.out", clearProps: "filter" },
      ];
      const tl = gsap.timeline();
      tl.to(shown, { value: 1, duration: 0.8, ease: "power1.out", onUpdate: paint }, 0)
        .to(view.current, { zoom: 1, duration: 0.9, ease: "expo.out" }, 0)
        .to(
          block,
          {
            log2: 0,
            duration: 1,
            ease: "none",
            onUpdate: () => {
              view.current.pixel = 2 ** block.log2;
            },
          },
          0,
        )
        .to(`.${s.counter}`, { autoAlpha: 0, duration: 0.4, ease: "power1.in" }, 0.85)
        .fromTo(all("nav"), ...blurIn(8, 0.5), 1);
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
    }

    const fonts = Promise.all(
      [
        `italic 400 1em ${serif.style.fontFamily}`,
        `400 1em ${sans.style.fontFamily}`,
        `500 1em ${sans.style.fontFamily}`,
      ].map((font) => document.fonts.load(font)),
    ).catch(() => undefined); // The fallback fonts still read fine.

    const images = loadImages(
      [plainPages.src, markedPages.src],
      (progress) => follow?.(progress * LOADING_SHARE),
      aborter.signal,
    ).catch((err: unknown) => {
      if (!aborter.signal.aborted) console.error("The front page images did not load", err);
      return null;
    });

    void Promise.all([images, fonts]).then(([bitmaps]) => {
      if (aborter.signal.aborted) return;
      if (bitmaps) setPages({ plain: bitmaps[0]!, marked: bitmaps[1]! });
      ctx.add(() => {
        play();
      });
    });

    return () => {
      aborter.abort();
      ctx.revert();
    };
  }, []);

  return (
    <main id="main" className={s.hero} data-landing>
      <div ref={rootRef} className={s.stage}>
        <PagesCanvas pages={pages} view={view} />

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

        <p className={s.counter} aria-hidden="true">
          <span ref={numberRef}>00</span>
          <span className={s.percent}>%</span>
        </p>
        <Cursor />
      </div>
    </main>
  );
}
