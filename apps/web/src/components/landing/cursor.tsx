"use client";

import { useEffect, useRef } from "react";
import s from "./landing.module.css";

const LEFT_AFTER_60FPS_FRAME = 0.7;
const FRAME_MS = 16.67;

/** A soft disc that trails the mouse. CSS shows it only where there is a mouse to trail. */
export function Cursor() {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const disc = ref.current!;
    let target: { x: number; y: number } | null = null;
    let at: { x: number; y: number } | null = null;
    let before = performance.now();
    let frame = 0;

    function tick(now: number) {
      frame = requestAnimationFrame(tick);
      const k = 1 - LEFT_AFTER_60FPS_FRAME ** ((now - before) / FRAME_MS);
      before = now;
      if (!target) return;
      at ??= { ...target };
      at.x += (target.x - at.x) * k;
      at.y += (target.y - at.y) * k;
      disc.style.transform = `translate(${at.x}px, ${at.y}px) translate(-50%, -50%)`;
    }
    function onMove(e: PointerEvent) {
      if (e.pointerType !== "mouse") return;
      const area = disc.parentElement!.getBoundingClientRect();
      target = { x: e.clientX - area.x, y: e.clientY - area.y };
      disc.style.opacity = "1";
    }
    function onLeave(e: MouseEvent) {
      if (!e.relatedTarget) disc.style.opacity = "0";
    }

    window.addEventListener("pointermove", onMove);
    document.addEventListener("mouseout", onLeave);
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("mouseout", onLeave);
    };
  }, []);

  return <div ref={ref} className={s.cursor} aria-hidden="true" />;
}
