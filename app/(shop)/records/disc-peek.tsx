"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { discFace, type DiscStyle } from "@/lib/disc-style";
import { discPixels, discSeed } from "@/lib/disc-paint";

// A coloured pressing shows a sliver of its disc above the cover in the Cards
// and Covers views; on hover it lifts out of the sleeve and turns (shop.css,
// .disc-peek). A phone has no hover, so there it does the same while its card
// crosses the middle of the screen. Plain black never reaches here (discStyle() returns null for
// it) and a picture disc can't be drawn from words, so both show nothing.
// Decoration only: the colour is in words on the record page.
//
// The disc starts as a flat CSS gradient (discFace) and is then painted with
// the 3D crate's own recipe (lib/disc-paint.ts) once it nears the screen, so
// a marble looks like a marble here too.

const SIZE = 320; // canvas pixels; CSS scales it to the cover
// Painted discs, kept so a change of view or filter doesn't paint them again.
const painted = new Map<string, Uint8ClampedArray>();

const idle = (run: () => void) =>
  typeof requestIdleCallback === "function"
    ? requestIdleCallback(run, { timeout: 600 })
    : window.setTimeout(run, 60);
const cancelIdle = (id: number) =>
  typeof cancelIdleCallback === "function" ? cancelIdleCallback(id) : clearTimeout(id);

// The middle of the screen, for phones: a strip a little shorter than a cover,
// so one row of discs is out at a time. One observer serves every disc.
const BAND = "-44% 0px -44% 0px";
let band: IntersectionObserver | null = null;
const inBand = new WeakMap<Element, (on: boolean) => void>();

function watchBand(el: Element, set: (on: boolean) => void) {
  band ??= new IntersectionObserver(
    (entries) => {
      for (const e of entries) inBand.get(e.target)?.(e.isIntersecting);
    },
    { rootMargin: BAND }
  );
  inBand.set(el, set);
  band.observe(el);
  return () => {
    band?.unobserve(el);
    inBand.delete(el);
    set(false);
  };
}

export function DiscPeek({ id, style }: { id: number; style: DiscStyle | undefined }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const peek = useRef<HTMLSpanElement>(null);
  const [ready, setReady] = useState(false);
  const [turning, setTurning] = useState(false);
  const show = !!style && style.mode !== "picture" && style.colors.length > 0;
  const key = show
    ? `${id}|${style.mode}|${style.parts ?? ""}|${style.colors.map((c) => c.hex + c.alpha).join("|")}`
    : "";

  useEffect(() => {
    const el = canvas.current;
    if (!el || !style || !key) return;
    let job = 0;
    const paint = () => {
      const ctx = el.getContext("2d");
      if (!ctx) return;
      let pixels = painted.get(key);
      if (!pixels) {
        pixels = discPixels(style, discSeed(id), SIZE);
        painted.set(key, pixels);
      }
      const image = ctx.createImageData(SIZE, SIZE);
      image.data.set(pixels);
      ctx.putImageData(image, 0, 0);
      setReady(true);
    };
    if (painted.has(key)) {
      paint();
      return;
    }
    // Wait until the disc is within a screen or so, then for a quiet moment.
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        io.disconnect();
        job = idle(paint);
      },
      { rootMargin: "700px 0px" }
    );
    io.observe(el);
    return () => {
      io.disconnect();
      if (job) cancelIdle(job);
    };
    // `key` stands for the style: the same key paints the same disc.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, key]);

  useEffect(() => {
    // The cover, not the disc: the disc moves when it lifts, and watching it
    // would have it flicker at the edge of the strip.
    const cover = peek.current?.parentElement;
    if (!cover || !show) return;
    if (!window.matchMedia("(hover: none)").matches) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    return watchBand(cover, setTurning);
  }, [show]);

  if (!show) return null;
  return (
    <span
      ref={peek}
      className={`disc-peek${turning ? " is-turning" : ""}`}
      style={{ "--disc": discFace(style) } as CSSProperties}
      aria-hidden="true"
    >
      <span className={`disc-peek-face${ready ? " is-painted" : ""}`}>
        <canvas ref={canvas} width={SIZE} height={SIZE} />
      </span>
    </span>
  );
}
