"use client";

import gsap from "gsap";
import { useEffect, useRef, useState } from "react";
import { sans, serif } from "@/app/fonts";
import { Cursor } from "./cursor";
import { loadPages, pagesReady, type Pages } from "./pages";
import { PagesCanvas, type View } from "./pages-canvas";
import s from "./sky.module.css";

/** How the pages arrive: how far in they start, and how coarse (log2 of the block size in px). */
const FULL = { zoom: 2.6, log2: 6, seconds: 1 };
const SHORT = { zoom: 1.2, log2: 4, seconds: 0.6 };
/** The counter holds here until the artwork and fonts are really ready. */
const LOADING_SHARE = 0.9;

export const wantsCalm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * The floating class pages, the disc that trails the mouse over them, and their arrival. The first
 * time a tab loads them, a counter follows the download and they zoom out of coarse blocks. After
 * that they only snap into focus, unless `always` asks for the full arrival.
 */
export function Sky(props: { always?: boolean; onArrive?: () => void }) {
  const { always = false, onArrive } = props;
  const counterRef = useRef<HTMLParagraphElement>(null);
  const numberRef = useRef<HTMLSpanElement>(null);
  const view = useRef<View>({ zoom: 1, pixel: 1 });
  const arrive = useRef(onArrive);
  const [pages, setPages] = useState<Pages | null>(null);

  useEffect(() => {
    const counter = counterRef.current!;
    // Kept, because undoing the animation on the way out paints the number once more.
    const number = numberRef.current!;
    const calm = wantsCalm();
    const full = always || !pagesReady();
    const from = full ? FULL : SHORT;
    const shown = { value: 0 };
    let left = false;

    const paint = () => {
      number.textContent = String(Math.round(shown.value * 100)).padStart(2, "0");
    };
    paint();
    Object.assign(
      view.current,
      calm ? { zoom: 1, pixel: 1 } : { zoom: from.zoom, pixel: 2 ** from.log2 },
    );

    const ctx = gsap.context(() => {});
    let follow: ReturnType<typeof gsap.quickTo> | undefined;
    ctx.add(() => {
      if (full) gsap.set(counter, { autoAlpha: 1 });
      follow = gsap.quickTo(shown, "value", {
        duration: 0.4,
        ease: "power1.out",
        onUpdate: paint,
      });
    });

    function play() {
      if (calm) return;
      follow?.tween.kill();
      const block = { log2: from.log2 };
      const focus = () => {
        view.current.pixel = 2 ** block.log2;
      };
      gsap.to(view.current, { zoom: 1, duration: from.seconds * 0.9, ease: "expo.out" });
      gsap.to(block, { log2: 0, duration: from.seconds, ease: "none", onUpdate: focus });
      if (!full) return;
      gsap.to(shown, { value: 1, duration: 0.8, ease: "power1.out", onUpdate: paint });
      gsap.to(counter, { autoAlpha: 0, duration: 0.4, delay: 0.85, ease: "power1.in" });
    }

    const fonts = Promise.all(
      [
        `italic 400 1em ${serif.style.fontFamily}`,
        `400 1em ${sans.style.fontFamily}`,
        `500 1em ${sans.style.fontFamily}`,
      ].map((font) => document.fonts.load(font)),
    ).catch(() => undefined); // The fallback fonts still read fine.

    const artwork = loadPages((progress) => {
      if (!left) follow?.(progress * LOADING_SHARE);
    }).catch((err: unknown) => {
      console.error("The artwork did not load", err);
      return null;
    });

    void Promise.all([artwork, fonts]).then(([loaded]) => {
      if (left) return;
      setPages(loaded);
      ctx.add(play);
      arrive.current?.();
    });

    return () => {
      left = true;
      ctx.revert();
    };
  }, [always]);

  return (
    <>
      <PagesCanvas pages={pages} view={view} />
      <p
        ref={counterRef}
        className={s.counter}
        data-waiting={always ? undefined : ""}
        aria-hidden="true"
      >
        <span ref={numberRef}>00</span>
        <span className={s.percent}>%</span>
      </p>
      <Cursor />
    </>
  );
}
