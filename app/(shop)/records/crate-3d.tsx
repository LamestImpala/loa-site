"use client";

import { useEffect, useRef, useState } from "react";
import type { CrateItem, CrateScene } from "./crate-scene";

// Movement before a press counts as a drag, not a tap.
const SLOP = 8;
// How many records past the drag a fast flick can carry.
const FLING_MAX = 7;
// A trackpad's sideways scroll is over when it has been quiet this long (ms).
const WHEEL_REST = 140;

type Drag = {
  id: number;
  x: number;
  y: number;
  from: number; // the crate's position when the drag began
  moving: boolean;
  lastX: number;
  lastT: number;
  v: number; // records a second
};

// The Crate view's bin as a three.js scene (crate-scene.ts). three.js is
// loaded here, on demand, so only shoppers who open the Crate download it.
// If the scene can't start (no WebGL), onUnavailable hands the stage back
// to the flat crate.
export default function Crate3D({
  items,
  names,
  index,
  fallCount,
  onGo,
  onOpen,
  onUnavailable,
}: {
  items: CrateItem[];
  // One-line names, in the same order: shown for the record under the mouse.
  names: string[];
  index: number;
  // Goes up each time "Down the rabbit hole" lands on a record.
  fallCount: number;
  // Move to this position in `items`.
  onGo: (position: number) => void;
  // The front record was tapped.
  onOpen: () => void;
  onUnavailable: () => void;
}) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<CrateScene | null>(null);
  const latest = useRef({ items, index, fallCount, onGo, onOpen, onUnavailable });
  const drag = useRef<Drag | null>(null);
  const [ready, setReady] = useState(false);
  const [hovered, setHovered] = useState(-1);

  // Keep the scene in step with the crate's position.
  useEffect(() => {
    const was = latest.current;
    latest.current = { items, index, fallCount, onGo, onOpen, onUnavailable };
    if (was.items === items && was.index === index && was.fallCount === fallCount) return;
    sceneRef.current?.update(items, index, was.fallCount !== fallCount);
  }, [items, index, fallCount, onGo, onOpen, onUnavailable]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    let cancelled = false;
    let scene: CrateScene | null = null;
    (async () => {
      try {
        const mod = await import("./crate-scene");
        await mod.loadCrateFonts(stage);
        if (cancelled) return;
        scene = mod.createCrateScene(stage, {
          reduceMotion: false,
          onReady: () => setReady(true),
          onHover: setHovered,
        });
        sceneRef.current = scene;
        scene.update(latest.current.items, latest.current.index);
      } catch {
        if (!cancelled) latest.current.onUnavailable();
      }
    })();
    return () => {
      cancelled = true;
      scene?.dispose();
      sceneRef.current = null;
    };
  }, []);

  // Hold the crate at a position, give a little past either end, and keep the
  // details beside it on the nearest record.
  function moveTo(position: number) {
    const last = latest.current.items.length - 1;
    const kept = Math.min(last, Math.max(0, position));
    sceneRef.current?.hold(kept);
    const near = Math.round(kept);
    if (near !== latest.current.index) latest.current.onGo(near);
  }
  function settle(position: number) {
    const last = latest.current.items.length - 1;
    sceneRef.current?.hold(null);
    latest.current.onGo(Math.min(last, Math.max(0, Math.round(position))));
  }

  // Sideways scrolling on a trackpad flips too. React's wheel listener is
  // passive, and this one has to stop the browser's own swipe-back gesture.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    let at: number | null = null;
    let rest: ReturnType<typeof setTimeout> | undefined;
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaX) <= Math.abs(e.deltaY) || e.ctrlKey) return;
      const scene = sceneRef.current;
      if (!scene || drag.current) return;
      e.preventDefault();
      const last = latest.current.items.length - 1;
      const by = (e.deltaMode === 1 ? e.deltaX * 16 : e.deltaX) / 110;
      at = Math.min(last, Math.max(0, (at ?? scene.position()) + by));
      moveTo(at);
      clearTimeout(rest);
      rest = setTimeout(() => {
        const to = at;
        at = null;
        if (to !== null) settle(to);
      }, WHEEL_REST);
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      clearTimeout(rest);
      stage.removeEventListener("wheel", onWheel);
    };
  }, []);

  // Dragging this far flips one record.
  const perRecord = () => Math.min(96, Math.max(56, (stageRef.current?.clientWidth ?? 400) / 6));

  return (
    <div
      ref={stageRef}
      className="crate-stage3d"
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0 || !sceneRef.current) return;
        drag.current = {
          id: e.pointerId,
          x: e.clientX,
          y: e.clientY,
          from: sceneRef.current.position(),
          moving: false,
          lastX: e.clientX,
          lastT: e.timeStamp,
          v: 0,
        };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || d.id !== e.pointerId) return;
        const dx = e.clientX - d.x;
        if (!d.moving) {
          if (Math.abs(dx) < SLOP || Math.abs(dx) < Math.abs(e.clientY - d.y)) return;
          d.moving = true;
          d.x = e.clientX; // start from here, so the crate doesn't jump
          e.currentTarget.setPointerCapture(e.pointerId);
        }
        const dt = Math.max(1, e.timeStamp - d.lastT) / 1000;
        const v = (d.lastX - e.clientX) / perRecord() / dt;
        d.v += (v - d.v) * Math.min(1, dt / 0.05);
        d.lastX = e.clientX;
        d.lastT = e.timeStamp;
        moveTo(d.from + (d.x - e.clientX) / perRecord());
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        if (!d || d.id !== e.pointerId) return;
        drag.current = null;
        if (d.moving) {
          // A finger that stopped before lifting isn't throwing.
          const v = e.timeStamp - d.lastT > 90 ? 0 : d.v;
          const carry = Math.min(FLING_MAX, Math.max(-FLING_MAX, v * 0.22));
          const at = d.from + (d.x - e.clientX) / perRecord();
          // A short quick swipe always turns at least one.
          const start = Math.round(d.from);
          let to = Math.round(at + carry);
          if (to === start && Math.abs(at - d.from) > 0.25) to = start + Math.sign(at - d.from);
          settle(to);
          return;
        }
        if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > SLOP) return;
        const position = sceneRef.current?.pick(e.clientX, e.clientY) ?? -1;
        if (position === -1) return;
        if (position === latest.current.index) onOpen();
        else onGo(position);
      }}
      onPointerCancel={() => {
        const d = drag.current;
        drag.current = null;
        if (d?.moving) settle(sceneRef.current?.position() ?? d.from);
      }}
    >
      <div className="crate-backdrop" aria-hidden="true" />
      {hovered !== -1 && names[hovered] ? (
        <p className="crate-peek" aria-hidden="true">
          {names[hovered]}
        </p>
      ) : null}
      {ready ? null : <p className="crate-stage3d-note">Filling the crate…</p>}
    </div>
  );
}
