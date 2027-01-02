"use client";

import { useEffect, useRef, type RefObject } from "react";
import type { Pages } from "./pages";
import s from "./sky.module.css";

/** Owned by the intro timeline and read here every frame. */
export type View = { zoom: number; pixel: number };

type Stamp = { x: number; y: number; strength: number; born: number };
type Box = { x: number; y: number; w: number; h: number };

const BRUSH_RADIUS = 240; // design px
const MASK_SCALE = 0.5;
const STAMP_EVERY = 0.12; // of the brush radius
const MOVING = 0.5;
const RESTING = 0.25;
const REST_MS = 50;
const FADE_SECONDS = 1.1;
const FORGET_BELOW = 0.004;
const MAX_DPR = 2;

function context(canvas: HTMLCanvasElement) {
  return canvas.getContext("2d")!;
}

/** A soft round brush: solid in the middle, clear at the rim. */
function drawBrush(brush: HTMLCanvasElement, r: number) {
  brush.width = brush.height = r * 2;
  const g = context(brush);
  const fill = g.createRadialGradient(r, r, 0, r, r, r);
  fill.addColorStop(0, "#000");
  fill.addColorStop(0.45, "rgba(0, 0, 0, 0.85)");
  fill.addColorStop(1, "rgba(0, 0, 0, 0)");
  g.fillStyle = fill;
  g.fillRect(0, 0, r * 2, r * 2);
}

/**
 * The floating class pages. The plain set is always drawn; the marked-up set shows through a mask
 * that the mouse paints and that fades about a second later. Touch screens have no cursor to paint
 * with, so they get the marked-up set in full.
 */
export function PagesCanvas(props: { pages: Pages | null; view: RefObject<View> }) {
  const { pages, view } = props;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imageRef = useRef<HTMLDivElement>(null);
  const unitRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const hero = canvas.parentElement!;
    // Kept, because leaving the page measures once more, after React has emptied the refs.
    const imageArea = imageRef.current!;
    const unit = unitRef.current!;
    const [layer, mask, brush, small] = Array.from({ length: 4 }, () =>
      document.createElement("canvas"),
    ) as [HTMLCanvasElement, HTMLCanvasElement, HTMLCanvasElement, HTMLCanvasElement];
    const ctx = context(canvas);
    const layerCtx = context(layer);
    const maskCtx = context(mask);
    const smallCtx = context(small);
    const touch = window.matchMedia("(hover: none)");

    let dpr = 1;
    let heroBox: Box = { x: 0, y: 0, w: 0, h: 0 };
    let image = heroBox;
    let radius = 0;
    let brushHalf = 0;

    let stamps: Stamp[] = [];
    let pointer: { x: number; y: number } | null = null;
    let last: { x: number; y: number } | null = null; // where the current path has reached
    let travel = 0;
    let movedAt = 0;
    let restedAt = 0;

    let drawn = "";
    let frame = 0;

    function measure() {
      const h = hero.getBoundingClientRect();
      const i = imageArea.getBoundingClientRect();
      dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      heroBox = { x: h.x, y: h.y, w: h.width, h: h.height };
      image = { x: i.x - h.x, y: i.y - h.y, w: i.width, h: i.height };
      radius = BRUSH_RADIUS * (unit.getBoundingClientRect().width / 100);
      brushHalf = Math.round(radius * MASK_SCALE);
      for (const c of [canvas, layer]) {
        c.width = Math.round(h.width * dpr);
        c.height = Math.round(h.height * dpr);
      }
      mask.width = Math.round(h.width * MASK_SCALE);
      mask.height = Math.round(h.height * MASK_SCALE);
      if (brushHalf > 0) drawBrush(brush, brushHalf);
      drawn = "";
    }

    /** Add stamps by distance and by time, never by frame, so every refresh rate looks the same. */
    function addStamps(now: number) {
      if (!pointer) return;
      const born = now / 1000;
      if (!last) {
        last = { ...pointer };
        travel = 0;
        movedAt = now;
      }
      const dx = pointer.x - last.x;
      const dy = pointer.y - last.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 0) {
        const step = radius * STAMP_EVERY;
        for (let d = step - travel; d <= dist; d += step) {
          stamps.push({
            x: last.x + (dx * d) / dist,
            y: last.y + (dy * d) / dist,
            strength: MOVING,
            born,
          });
        }
        travel = (travel + dist) % step;
        last = { ...pointer };
        movedAt = now;
      } else if (now - movedAt >= REST_MS && now - restedAt >= REST_MS) {
        stamps.push({ ...pointer, strength: RESTING, born });
        restedAt = now;
      }
    }

    /** Redrawn from the list each frame: fading a canvas in place would leave a ghost trail. */
    function drawMask(now: number) {
      maskCtx.clearRect(0, 0, mask.width, mask.height);
      stamps = stamps.filter((stamp) => {
        const alpha = stamp.strength * Math.exp(-(now / 1000 - stamp.born) / FADE_SECONDS);
        if (alpha < FORGET_BELOW) return false;
        maskCtx.globalAlpha = alpha;
        maskCtx.drawImage(
          brush,
          stamp.x * MASK_SCALE - brushHalf,
          stamp.y * MASK_SCALE - brushHalf,
        );
        return true;
      });
      maskCtx.globalAlpha = 1;
    }

    function drawPages({ plain, marked }: Pages, zoom: number, showAll: boolean) {
      const w = image.w * zoom;
      const h = image.h * zoom;
      const x = image.x + (image.w - w) / 2;
      const y = image.y + (image.h - h) / 2;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, heroBox.w, heroBox.h);
      ctx.drawImage(showAll ? marked : plain, x, y, w, h);
      if (!showAll && stamps.length > 0) {
        layerCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        layerCtx.clearRect(0, 0, heroBox.w, heroBox.h);
        layerCtx.drawImage(marked, x, y, w, h);
        layerCtx.globalCompositeOperation = "destination-in";
        layerCtx.drawImage(mask, 0, 0, heroBox.w, heroBox.h);
        layerCtx.globalCompositeOperation = "source-over";
        ctx.setTransform(1, 0, 0, 1, 0, 0); // the layer is already at device size
        ctx.drawImage(layer, 0, 0);
      }
    }

    /** Square blocks, in CSS px, on a grid that starts at the top left of the hero. */
    function pixelate(block: number) {
      small.width = Math.ceil(heroBox.w / block);
      small.height = Math.ceil(heroBox.h / block);
      smallCtx.imageSmoothingQuality = "high";
      smallCtx.drawImage(canvas, 0, 0, heroBox.w / block, heroBox.h / block);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, heroBox.w, heroBox.h);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(small, 0, 0, small.width * block, small.height * block);
      ctx.imageSmoothingEnabled = true;
    }

    function tick(now: number) {
      frame = requestAnimationFrame(tick);
      // A hidden or not yet laid out page has nothing to draw on.
      if (!canvas.width || !canvas.height || !mask.width || !mask.height || !brushHalf) return;
      const showAll = touch.matches;
      if (!showAll) addStamps(now);
      if (!pages) return;

      const { zoom, pixel } = view.current;
      const state = `${zoom} ${pixel} ${showAll}`;
      if (state === drawn && stamps.length === 0) return; // Nothing has changed since the last frame.
      const fading = stamps.length > 0;
      drawMask(now);
      drawPages(pages, zoom, showAll);
      if (pixel > 1) pixelate(pixel);
      // Once more after the last stamp goes, so the pages end completely plain.
      drawn = fading ? "" : state;
    }

    function onMove(e: PointerEvent) {
      if (e.pointerType !== "mouse") return;
      const h = hero.getBoundingClientRect(); // not the measured box: the page may have scrolled
      const x = e.clientX - h.x;
      const y = e.clientY - h.y;
      // Out of the brush's reach there is nothing to mark, so let the canvas rest.
      if (x < -radius || y < -radius || x > h.width + radius || y > h.height + radius)
        pointer = last = null;
      else pointer = { x, y };
    }
    function onLeave(e: MouseEvent) {
      if (e.relatedTarget) return;
      pointer = last = null;
    }

    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(hero);
    window.addEventListener("pointermove", onMove);
    document.addEventListener("mouseout", onLeave);
    // Draw only while the pages are on screen.
    const watch = new IntersectionObserver((entries) => {
      cancelAnimationFrame(frame);
      if (entries.at(-1)!.isIntersecting) frame = requestAnimationFrame(tick);
    });
    watch.observe(hero);
    return () => {
      cancelAnimationFrame(frame);
      watch.disconnect();
      resize.disconnect();
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("mouseout", onLeave);
    };
  }, [pages, view]);

  return (
    <>
      <canvas ref={canvasRef} className={s.canvas} aria-hidden="true" />
      <div ref={imageRef} className={s.image} />
      <div ref={unitRef} className={s.unit} />
    </>
  );
}
