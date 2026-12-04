import { useEffect, useLayoutEffect, useRef } from "react";
import { addAfterEffect } from "@react-three/fiber";
import * as THREE from "three";
import { securityCameras } from "../../config/cameras";
import { CCTV_ASPECT } from "../../config/cctv";
import { incidentConfig } from "../../config/incident";
import { subjects } from "../../config/subjects";
import { formatClock } from "../../lib/format";
import { DEFAULT_FRAME, videoRegistry } from "../../lib/videoRegistry";
import { getRoomMeshes, viewport } from "../../scene/viewportCamera";
import { useReplayStore } from "../../store/useReplayStore";
import { useViewStore } from "../../store/useViewStore";
import type { CameraId, RoomBounds } from "../../types/security";
import { subjectSample } from "../sentry/SceneActors";
import { demoLook } from "./demoLook";
import { BEAT, clockAt, consoleAt, type ConsoleState, FORECAST_HORIZON, GHOST_TIMES, ghostAt, incidentTime, rateAt, STAGES, stageAt } from "./demo2Script";
import { CAMERA_ORDER, DEMO_SUBJECT, easeOut, span } from "./demoScript";
import { useLabelObstacle } from "./labelFit";
import { leadInOpen } from "./leadIn";
import { alongAt, PATH_STEP, pointAt } from "./pathLine";
import { recordingSources } from "./recordingSources";
import { metres, roomSize } from "./roomSize";
import { useDemoStore } from "./useDemoStore";

/** The console's tones on its two canvases (the accent is the overlay's cyan-300; amber is the forecast's, as in the scene). */
const CYAN = "83,234,253";
const SLATE = "148,163,184";
const WHITE = "241,245,249";
const AMBER = "255,194,51";
const rgba = (tone: string, alpha: number) => `rgba(${tone},${Math.min(1, Math.max(0, alpha)).toFixed(3)})`;

/** The console's type: small capitals in a fixed pitch, set wide; figures keep their columns. */
const TYPE = "font-console leading-none font-medium tracking-[0.1em] whitespace-nowrap uppercase tabular-nums";
/** One letter of it takes this much of its size (JetBrains Mono's pitch, and the tracking above). */
const PITCH = 0.7;
/** A panel: a hairline frame on the picture, dark enough behind for its figures to read on the room's orange. */
const PANEL = `absolute flex-col border border-cyan-300/25 bg-ink-950/80 text-slate-300 ${TYPE}`;
const HEAD = "flex h-[2.1em] items-center border-b border-cyan-300/20 px-[1.1em]";
const HEAD_MARK = "mr-[0.6em] h-[0.95em] w-[0.3em] bg-cyan-300";
/** A panel's corners are picked out, over its frame. */
const CORNER = "absolute h-[0.7em] w-[0.7em] border-cyan-300";
/** What a figure is, in small letters beside or over it. */
const NOTE = "text-slate-400";
/** A panel is 30 of its own em wide; its sides' padding (em). */
const PANEL_EM = 30;
const PANEL_PAD = 1.1;

/** A camera's range bar: this many segments of this many metres each. */
const SEGMENTS = 28;
const SEGMENT_M = 0.5;
/** While a camera has nobody to range, a block of this many segments runs along its bar; each camera's this far behind the one before (share of a run). */
const SEARCH_BLOCK = 4;
const SEARCH_LAG = 0.27;
/**
 * As he comes into the incident the cameras lock on as they did at the first lock: over this much of it (s;
 * 0.35 s on screen at the pace his walk in is replayed at) their bars and figures run out to him.
 */
const ENTRY_LOCK = 0.56;
/** The cameras' lines of sight end at his chest, as the scene's do (m over the floor). */
const CHEST = 1.05;
/** A camera has him when its recording has his cut-out about the shown moment (recordingSources). */
const SEEN = 0.5;

/**
 * The map: the room from above, its long side across (north on the left, as the wide shots see it). Beyond
 * the walls it keeps this much floor, along and across (m): a camera hangs a little outside the scan's box,
 * and the cameras' numbers stand there.
 */
const MAP_MARGIN = [0.975, 0.65] as const;
const MAP_ASPECT = 0.3935;
/** Until the scan has reported its box: the room as config/cameras.ts gives it. */
const ROOM: Pick<RoomBounds, "min" | "max"> = { min: [-2.4, 0, -6.78], max: [2.4, 3.05, 6.78] };
/** A camera's view on the map reaches this far (m). */
const WEDGE = 4.6;

/** The strip: one tick for this many seconds of the incident, this high for 0 to 4 cameras that have him (share of the strip). */
const TICK = 0.2;
const LEVELS = [0.16, 0.42, 0.62, 0.82, 1];

const CAMERAS = CAMERA_ORDER.map((id) => {
  const [number, ...where] = (securityCameras.find((c) => c.id === id)?.name ?? id).split(" \u00B7 ");
  return { id, number, where: where.join(" \u00B7 ") };
});
const SUBJECT = subjects.find((s) => s.id === DEMO_SUBJECT)?.label ?? "SUBJECT";
const INCIDENT = incidentConfig.name.split(" \u00B7 ")[0];
/** The widest the stage's chip gets (em): its number, the longest name, its padding. */
const STAGE_EM = (3 + Math.max(...STAGES.map((s) => s.name.length))) * PITCH + 1.5;
const PIPS_EM = STAGES.length * 0.55 + (STAGES.length - 1) * 0.3;

const eye = new THREE.Vector3();
const ahead = new THREE.Vector3();
const spot = { x: 0, y: 0 };

/** What a frame of the console is drawn from. */
interface Frame {
  e: number;
  st: ConsoleState;
  /** Incident time the scene shows. */
  T: number;
  /** His place on the floor (x, z), or null while there is nobody at the shown moment. */
  at: [number, number] | null;
  /** Per camera, 0..1: how far it has him ranged (the script's lock, and the lock-on as he comes into the incident). */
  found: number[];
  /** Per camera: its place and where it looks (x, z; rad on the map), half its horizontal field of view, 0..1 how much it has him. */
  cameras: { x: number; z: number; angle: number; half: number; has: number }[];
  /** Metres he has walked along his path; his speed (m/s) and the way he goes (rad on the map) there. */
  walked: number;
  speed: number;
  course: number;
}

/**
 * The room from above: its outline on a one-metre grid, the four cameras and what they see, him and the line
 * he has walked, the cameras' lines of sight to him, the forecast, and where the viewport looks from.
 * `u`: the panel's em (px).
 */
function drawMap(ctx: CanvasRenderingContext2D, cw: number, ch: number, dpr: number, u: number, f: Frame) {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cw, ch);
  const b = useViewStore.getState().roomBounds ?? ROOM;
  const zc = (b.min[2] + b.max[2]) / 2;
  const xc = (b.min[0] + b.max[0]) / 2;
  const k = Math.min(cw / (b.max[2] - b.min[2] + 2 * MAP_MARGIN[0]), ch / (b.max[0] - b.min[0] + 2 * MAP_MARGIN[1]));
  const sx = (z: number) => cw / 2 + (z - zc) * k;
  const sy = (x: number) => ch / 2 - (x - xc) * k;
  // (hairlines on whole device pixels)
  const hairDev = Math.max(1, Math.round(u * 0.09 * dpr));
  const hair = hairDev / dpr;
  const snap = (v: number) => (Math.round(v * dpr) + (hairDev % 2) / 2) / dpr;
  const x0 = snap(sx(b.min[2]));
  const x1 = snap(sx(b.max[2]));
  const y0 = snap(sy(b.max[0]));
  const y1 = snap(sy(b.min[0]));
  const line = demoLook.pathLine;
  ctx.lineCap = "butt";
  ctx.lineJoin = "round";

  // ---- the floor: a line every metre, the walls
  ctx.lineWidth = hair;
  ctx.strokeStyle = rgba(CYAN, 0.1);
  ctx.beginPath();
  for (let z = Math.ceil(b.min[2] + 0.2); z <= b.max[2] - 0.2; z++) {
    ctx.moveTo(snap(sx(z)), y0);
    ctx.lineTo(snap(sx(z)), y1);
  }
  for (let x = Math.ceil(b.min[0] + 0.2); x <= b.max[0] - 0.2; x++) {
    ctx.moveTo(x0, snap(sy(x)));
    ctx.lineTo(x1, snap(sy(x)));
  }
  ctx.stroke();

  // ---- what each camera sees: its horizontal field of view, brighter while it has him
  ctx.save();
  ctx.beginPath();
  ctx.rect(x0, y0, x1 - x0, y1 - y0);
  ctx.clip();
  const reach = WEDGE * k;
  for (const c of f.cameras) {
    const px = sx(c.z);
    const py = sy(c.x);
    const fill = ctx.createRadialGradient(px, py, 0, px, py, reach);
    fill.addColorStop(0, rgba(CYAN, 0.13 + 0.2 * c.has));
    fill.addColorStop(1, rgba(CYAN, 0));
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.arc(px, py, reach, c.angle - c.half, c.angle + c.half);
    ctx.closePath();
    ctx.fill();
    const edge = ctx.createRadialGradient(px, py, 0, px, py, reach);
    edge.addColorStop(0, rgba(CYAN, 0.3 + 0.4 * c.has));
    edge.addColorStop(1, rgba(CYAN, 0));
    ctx.strokeStyle = edge;
    ctx.beginPath();
    for (const side of [-1, 1]) {
      ctx.moveTo(px, py);
      ctx.lineTo(px + Math.cos(c.angle + side * c.half) * reach, py + Math.sin(c.angle + side * c.half) * reach);
    }
    ctx.stroke();
  }
  ctx.restore();
  ctx.strokeStyle = rgba(SLATE, 0.8);
  ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);

  // ---- north, and what a square of the grid is
  ctx.font = `600 ${(0.78 * u).toFixed(2)}px "JetBrains Mono Variable", ui-monospace, monospace`;
  ctx.textBaseline = "middle";
  ctx.fillStyle = rgba(SLATE, 0.85);
  ctx.strokeStyle = rgba(SLATE, 0.85);
  const ny = snap(y0 / 2);
  ctx.beginPath();
  ctx.moveTo(x0 + 1.5 * u, ny);
  ctx.lineTo(x0 + 0.35 * u, ny);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x0, ny);
  ctx.lineTo(x0 + 0.55 * u, ny - 0.3 * u);
  ctx.lineTo(x0 + 0.55 * u, ny + 0.3 * u);
  ctx.closePath();
  ctx.fill();
  ctx.textAlign = "left";
  ctx.fillText("N", x0 + 1.9 * u, ny + 0.04 * u);
  ctx.textAlign = "right";
  ctx.fillText("GRID 1 M", x1, (y1 + ch) / 2 + 0.04 * u);

  // ---- the line he has walked
  if (line && f.at && f.st.trail > 0) {
    ctx.strokeStyle = rgba(CYAN, 0.9 * f.st.trail);
    ctx.lineWidth = Math.max(1.25, 0.15 * u);
    ctx.beginPath();
    const n = Math.min(Math.floor(f.walked / PATH_STEP), line.line.length - 1);
    for (let i = 0; i <= n; i += 2) {
      const p = line.line[i];
      if (i === 0) ctx.moveTo(sx(p[2]), sy(p[0]));
      else ctx.lineTo(sx(p[2]), sy(p[0]));
    }
    ctx.lineTo(sx(f.at[1]), sy(f.at[0]));
    ctx.stroke();
  }

  // ---- the timeline's earlier moments: where he was at each
  if (line) {
    GHOST_TIMES.forEach((t, i) => {
      const alpha = f.T >= t ? ghostAt(f.e, i) : 0;
      if (alpha <= 0.004) return;
      pointAt(line, alongAt(line, t), spot);
      const r = 0.42 * u;
      ctx.save();
      ctx.translate(sx(spot.y), sy(spot.x));
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = rgba("4,7,12", 0.9 * alpha);
      ctx.strokeStyle = rgba(WHITE, alpha);
      ctx.lineWidth = Math.max(1, 0.11 * u);
      ctx.fillRect(-r / 2, -r / 2, r, r);
      ctx.strokeRect(-r / 2, -r / 2, r, r);
      ctx.restore();
    });
  }

  // ---- the forecast, as the scene has it on the floor: where his speed and heading take him, and the route to the exit
  const fc = demoLook.forecast;
  if (f.at && (fc.arrow > 0.004 || fc.route > 0.004)) {
    const px = sx(f.at[1]);
    const py = sy(f.at[0]);
    // (heading 0 = +z: to the right on the map; +x is up)
    const dx = Math.cos(fc.heading);
    const dy = -Math.sin(fc.heading);
    const len = fc.speed * FORECAST_HORIZON * k;
    const tx = px + dx * len;
    const ty = py + dy * len;
    ctx.lineWidth = Math.max(1.25, 0.16 * u);
    if (fc.route > 0.004 && demoLook.pathInfo.length > 0) {
      const [ex, , ez] = demoLook.pathInfo.entry;
      ctx.strokeStyle = rgba(AMBER, 0.85 * fc.route);
      ctx.setLineDash([0.42 * u, 0.32 * u]);
      ctx.beginPath();
      ctx.moveTo(fc.arrow > 0.004 ? tx : px, fc.arrow > 0.004 ? ty : py);
      ctx.lineTo(sx(ez), sy(ex));
      ctx.stroke();
      ctx.setLineDash([]);
      const r = 0.34 * u;
      ctx.fillStyle = rgba(AMBER, fc.route);
      ctx.fillRect(sx(ez) - r, sy(ex) - r, 2 * r, 2 * r);
    }
    if (fc.arrow > 0.004 && len > 0.7 * u) {
      const head = 0.62 * u;
      ctx.strokeStyle = rgba(AMBER, fc.arrow);
      ctx.fillStyle = rgba(AMBER, fc.arrow);
      ctx.beginPath();
      ctx.moveTo(px + dx * 0.6 * u, py + dy * 0.6 * u);
      ctx.lineTo(tx - dx * head * 0.8, ty - dy * head * 0.8);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(tx - dx * head - dy * head * 0.5, ty - dy * head + dx * head * 0.5);
      ctx.lineTo(tx - dx * head + dy * head * 0.5, ty - dy * head - dx * head * 0.5);
      ctx.closePath();
      ctx.fill();
    }
  }

  // ---- the cameras: their lines of sight to him, a square each (filled while it has him), its number
  ctx.lineWidth = hair;
  f.cameras.forEach((c, i) => {
    const px = sx(c.z);
    const py = sy(c.x);
    if (f.at && c.has > 0.02) {
      // (at the lock the line runs out from the camera to him)
      const run = f.found[i];
      ctx.strokeStyle = rgba(CYAN, 0.75 * c.has);
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px + (sx(f.at[1]) - px) * run, py + (sy(f.at[0]) - py) * run);
      ctx.stroke();
    }
  });
  f.cameras.forEach((c, i) => {
    const px = Math.round(sx(c.z) * dpr) / dpr;
    const py = Math.round(sy(c.x) * dpr) / dpr;
    const r = Math.round(0.34 * u * dpr) / dpr;
    const on = c.has > SEEN;
    ctx.fillStyle = on ? rgba(CYAN, 1) : "rgb(4,7,12)";
    ctx.fillRect(px - r, py - r, 2 * r, 2 * r);
    ctx.strokeStyle = rgba(CYAN, on ? 1 : 0.7);
    ctx.strokeRect(px - r + hair / 2, py - r + hair / 2, 2 * r - hair, 2 * r - hair);
    // (its number: outside the room, on the wall's side of it)
    ctx.fillStyle = on ? rgba(CYAN, 1) : rgba(SLATE, 0.85);
    ctx.textAlign = "center";
    const below = c.x < xc;
    ctx.fillText(CAMERAS[i].number.replace(/\D+/g, ""), Math.min(Math.max(px, 0.75 * u), cw - 0.75 * u), py + (below ? 1 : -1) * 0.98 * u + 0.04 * u);
  });

  // ---- where the viewport looks from, and what it takes in (at the map's edge when it is out over the room)
  const view = viewport.camera;
  if (f.st.viewpoint && view) {
    view.getWorldPosition(eye);
    view.getWorldDirection(ahead);
    if (Math.hypot(ahead.x, ahead.z) > 1e-3) {
      const angle = Math.atan2(-ahead.x, ahead.z);
      const inset = 0.55 * u;
      const px = Math.min(Math.max(sx(eye.z), inset), cw - inset);
      const py = Math.min(Math.max(sy(eye.x), inset), ch - inset);
      const inside = Math.abs(px - sx(eye.z)) < 0.5 && Math.abs(py - sy(eye.x)) < 0.5;
      if (inside) {
        const half = Math.min(Math.atan(Math.tan((view.fov * Math.PI) / 360) * view.aspect), 0.9);
        const far = 1.9 * k;
        const cone = ctx.createRadialGradient(px, py, 0, px, py, far);
        cone.addColorStop(0, rgba(WHITE, 0.3));
        cone.addColorStop(1, rgba(WHITE, 0));
        ctx.fillStyle = cone;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.arc(px, py, far, angle - half, angle + half);
        ctx.closePath();
        ctx.fill();
      }
      const r = 0.5 * u;
      ctx.fillStyle = rgba(WHITE, inside ? 1 : 0.7);
      ctx.beginPath();
      ctx.moveTo(px + Math.cos(angle) * r, py + Math.sin(angle) * r);
      ctx.lineTo(px + Math.cos(angle + 2.5) * r, py + Math.sin(angle + 2.5) * r);
      ctx.lineTo(px + Math.cos(angle - 2.5) * r, py + Math.sin(angle - 2.5) * r);
      ctx.closePath();
      ctx.fill();
    }
  }

  // ---- him: a ring and a dot, a tick the way he goes; at the lock a ring runs out from him
  if (f.at && f.found[0] > 0) {
    const px = sx(f.at[1]);
    const py = sy(f.at[0]);
    const gain = Math.min(1, f.found[0] * 2);
    const ping = f.e < BEAT.reveal ? span(f.e, BEAT.lock, BEAT.lock + 0.7) : 1;
    if (ping < 1) {
      ctx.strokeStyle = rgba(CYAN, 0.9 * (1 - ping));
      ctx.lineWidth = Math.max(1, 0.12 * u);
      ctx.beginPath();
      ctx.arc(px, py, (0.6 + 2.6 * ping) * u, 0, 2 * Math.PI);
      ctx.stroke();
    }
    ctx.fillStyle = rgba("4,7,12", 0.85 * gain);
    ctx.beginPath();
    ctx.arc(px, py, 0.6 * u, 0, 2 * Math.PI);
    ctx.fill();
    ctx.strokeStyle = rgba(CYAN, gain);
    ctx.lineWidth = Math.max(1.25, 0.15 * u);
    ctx.stroke();
    if (f.speed > 0.3) {
      ctx.beginPath();
      ctx.moveTo(px + Math.cos(f.course) * 0.6 * u, py + Math.sin(f.course) * 0.6 * u);
      ctx.lineTo(px + Math.cos(f.course) * 1.15 * u, py + Math.sin(f.course) * 1.15 * u);
      ctx.stroke();
    }
    ctx.fillStyle = rgba(WHITE, gain);
    ctx.beginPath();
    ctx.arc(px, py, 0.26 * u, 0, 2 * Math.PI);
    ctx.fill();
  }

  // ---- the search: its line crosses the map as it crosses the recordings
  if (f.st.sweep >= 0) {
    const px = f.st.sweep * cw;
    const wake = ctx.createLinearGradient(px - 3 * u, 0, px, 0);
    wake.addColorStop(0, rgba(CYAN, 0));
    wake.addColorStop(1, rgba(CYAN, 0.28));
    ctx.fillStyle = wake;
    ctx.fillRect(px - 3 * u, 0, 3 * u, ch);
    ctx.fillStyle = rgba(WHITE, 0.95);
    ctx.fillRect(px - hair, 0, Math.max(hair, 0.13 * u), ch);
  }
}

/**
 * The incident's seconds as a strip of ticks: each as high as the number of cameras that have him then, bright
 * up to the shown moment, which a white line marks (with a wake as long as the replay is fast, behind it).
 */
function drawStrip(ctx: CanvasRenderingContext2D, cw: number, ch: number, dpr: number, cover: Uint8Array | null, duration: number, shown: number, rate: number, e: number, T: number) {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cw, ch);
  const n = cover?.length ?? Math.max(2, Math.round(duration / TICK));
  const pitch = cw / n;
  const tick = Math.max(1, Math.round(pitch * 0.5 * dpr)) / dpr;
  const head = Math.min(Math.max(shown / duration, 0), 1) * cw;
  for (let pass = 0; pass < 4; pass++) {
    const lit = pass % 2 === 1;
    const played = pass >= 2;
    ctx.fillStyle = lit ? rgba(CYAN, played ? 1 : 0.34) : rgba(SLATE, played ? 0.75 : 0.36);
    for (let i = 0; i < n; i++) {
      const count = cover ? cover[i] : 0;
      if (count > 0 !== lit || (i + 0.5) * pitch <= head !== played) continue;
      const h = Math.max(1, Math.round(ch * LEVELS[Math.min(count, LEVELS.length - 1)] * dpr)) / dpr;
      ctx.fillRect(Math.round(i * pitch * dpr) / dpr, ch - h, tick, h);
    }
  }
  // (the timeline's earlier moments)
  GHOST_TIMES.forEach((t, i) => {
    const alpha = T >= t ? ghostAt(e, i) : 0;
    if (alpha <= 0.004) return;
    ctx.fillStyle = rgba(WHITE, alpha);
    ctx.fillRect(Math.round((t / duration) * cw * dpr) / dpr, 0, Math.max(tick, 2 / dpr), ch);
  });
  const wide = Math.max(2, Math.round(0.16 * ch));
  const len = Math.min(Math.abs(rate) * 1.3, 7) * ch;
  if (len > 1) {
    const from = head - Math.sign(rate) * len;
    const wake = ctx.createLinearGradient(from, 0, head, 0);
    wake.addColorStop(0, rgba(WHITE, 0));
    wake.addColorStop(1, rgba(WHITE, 0.6));
    ctx.fillStyle = wake;
    ctx.fillRect(Math.min(from, head), 0, len, ch);
  }
  ctx.shadowColor = rgba(CYAN, 0.95);
  ctx.shadowBlur = 0.6 * ch * dpr;
  ctx.fillStyle = "#fff";
  ctx.fillRect(Math.min(Math.max(head - wide / 2, 0), cw - wide), 0, wide, ch);
  ctx.shadowBlur = 0;
}

function Corners() {
  return (
    <>
      <span className={`${CORNER} -top-px -left-px border-t border-l`} />
      <span className={`${CORNER} -top-px -right-px border-t border-r`} />
      <span className={`${CORNER} -bottom-px -left-px border-b border-l`} />
      <span className={`${CORNER} -right-px -bottom-px border-r border-b`} />
    </>
  );
}

/** Sets an element's text, its `data-on` flag or its `data-state`, only when it differs. */
const text = (el: Element | null, v: string) => {
  if (el && el.textContent !== v) el.textContent = v;
};
const flag = (el: Element | null, on: boolean) => {
  if (el && el.hasAttribute("data-on") !== on) el.toggleAttribute("data-on", on);
};
const state = (el: HTMLElement | null, v: string) => {
  if (el && el.dataset.state !== v) el.dataset.state = v;
};
const show = (el: HTMLElement | null, on: boolean, as = "flex") => {
  const v = on ? as : "none";
  if (el && el.style.display !== v) el.style.display = v;
};

/**
 * DEMO 2's console: instrument panels round the picture, in the look of an analysis tool. Beside the brand,
 * the stage of the pipeline the picture is at and the incident; beside the clock, the footage's or the scan's
 * own figures. Bottom left, the four cameras: whether each has him, how far from him it is, how its recording
 * is set against the others in time. Bottom right, the subject: whether he is tracked, which cameras have him,
 * his speed, his heading, the metres he has walked, and the room from above with all of it on it. Along the
 * bottom edge, the incident's forty seconds: how many cameras have him at each, and where the replay is.
 *
 * Every figure is read from the reconstruction at the shown moment (the fused track, the cameras' calibrated
 * poses, his cut-outs in the recordings, the scan's mesh); only the stage's name and when the parts are on
 * screen are the script's (consoleAt). All of it sits outside the column the captions keep to: the panels
 * need a landscape window with room beside that column, a 4:5 crop of a 16:9 recording leaves them out, and
 * a portrait window gets the strip alone. Written straight to the elements from the demo clock, right after
 * the viewport has drawn its frame, like the overlay's own.
 */
export function Demo2Console() {
  const offsets = useReplayStore((s) => s.cameraOffsets);
  const root = useRef<HTMLDivElement>(null);
  const flankLeft = useRef<HTMLDivElement>(null);
  const flankRight = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLSpanElement>(null);
  const pips = useRef<HTMLSpanElement>(null);
  const pip = useRef<(HTMLSpanElement | null)[]>([]);
  const incident = useRef<HTMLSpanElement>(null);
  const facts = useRef<HTMLSpanElement>(null);
  const cameras = useRef<HTMLDivElement>(null);
  const lamps = useRef<(HTMLSpanElement | null)[]>([]);
  const ranges = useRef<(HTMLSpanElement | null)[]>([]);
  const bars = useRef<(HTMLDivElement | null)[]>([]);
  const person = useRef<HTMLDivElement>(null);
  const status = useRef<HTMLSpanElement>(null);
  const statusDot = useRef<HTMLSpanElement>(null);
  const statusText = useRef<HTMLSpanElement>(null);
  const figures = useRef<HTMLDivElement>(null);
  const chips = useRef<(HTMLSpanElement | null)[]>([]);
  const speed = useRef<HTMLSpanElement>(null);
  const heading = useRef<HTMLSpanElement>(null);
  const walked = useRef<HTMLSpanElement>(null);
  const map = useRef<HTMLCanvasElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const ticks = useRef<HTMLCanvasElement>(null);
  const until = useRef<HTMLSpanElement>(null);
  useLabelObstacle(cameras);
  useLabelObstacle(person);
  /** Writes the demo clock's state to the elements above. */
  const sync = useRef<() => void>(() => {});

  useEffect(() => {
    /** The window the parts were last laid out for, and what there is room for in it. */
    const lay = { W: 0, H: 0, dpr: 1, panels: false, flanks: false, em: 10, side: 0, type: 10, mapW: 0, mapH: 0, ticksW: 0, ticksH: 0 };
    /** Cameras that have him, per tick of the strip (null until his cut-outs are loaded). */
    let cover: Uint8Array | null = null;
    let coverTried = -1;
    let triangles = 0;

    const layout = (W: number, H: number) => {
      lay.W = W;
      lay.H = H;
      lay.dpr = Math.min(window.devicePixelRatio || 1, 2);
      const band = (W - Math.min(W, 0.8 * H)) / 2;
      // ---- the two panels: as wide as the recording beside the tracking shot, in the band beside the captions' column
      // (no wider than in a 16:9 window of this height; and not at all where the band leaves them too small to read)
      const w = Math.min(0.24 * W, band - 0.03 * W, 0.43 * H);
      lay.panels = W > H && w >= Math.min(0.185 * W, 0.33 * H);
      lay.em = w / PANEL_EM;
      if (lay.panels) {
        for (const el of [cameras.current, person.current]) {
          if (!el) continue;
          el.style.width = `${w.toFixed(1)}px`;
          el.style.fontSize = `${lay.em.toFixed(3)}px`;
          el.style.bottom = `${(0.05 * H).toFixed(1)}px`;
        }
        if (cameras.current) cameras.current.style.left = `${(0.018 * W).toFixed(1)}px`;
        if (person.current) person.current.style.right = `${(0.018 * W).toFixed(1)}px`;
        lay.mapW = Math.round(w - 2 - 2 * PANEL_PAD * lay.em);
        lay.mapH = Math.round(lay.mapW * MAP_ASPECT);
        if (map.current) {
          map.current.style.width = `${lay.mapW}px`;
          map.current.style.height = `${lay.mapH}px`;
          map.current.width = Math.round(lay.mapW * lay.dpr);
          map.current.height = Math.round(lay.mapH * lay.dpr);
        }
      }
      // ---- beside the top bar, at its height and a little under the size of its own letters
      lay.type = Math.min(Math.max(9, Math.min(0.0145 * H, 0.026 * W)), 24);
      const label = Math.min(Math.max(10, Math.min(0.017 * H, 0.029 * W)), 28);
      lay.side = band - 0.03 * W;
      lay.flanks = W > H && lay.side >= STAGE_EM * lay.type;
      for (const el of [flankLeft.current, flankRight.current]) {
        if (!el) continue;
        el.style.fontSize = `${lay.type.toFixed(2)}px`;
        el.style.top = `${(0.024 * H + label / 2).toFixed(1)}px`;
      }
      if (flankLeft.current) flankLeft.current.style.left = `${(0.018 * W).toFixed(1)}px`;
      if (flankRight.current) flankRight.current.style.right = `${(0.018 * W).toFixed(1)}px`;
      show(pips.current, lay.side >= (STAGE_EM + 0.9 + PIPS_EM) * lay.type);
      show(incident.current, lay.side >= (STAGE_EM + 1.8 + PIPS_EM + INCIDENT.length * PITCH) * lay.type, "");
      // ---- the strip along the bottom edge, under the caption
      if (strip.current) {
        const s = strip.current.style;
        s.left = s.right = `${(0.018 * W).toFixed(1)}px`;
        s.bottom = `${(0.012 * H).toFixed(1)}px`;
        s.height = `${Math.round(Math.min(0.024 * H, 0.032 * W))}px`;
        s.fontSize = `${Math.min(Math.max(8, Math.min(0.0125 * H, 0.024 * W)), 20).toFixed(2)}px`;
      }
      lay.ticksW = 0; // (measured below: it takes what the strip's labels leave)
    };

    /** The footage's and the scan's own figures, the longest that fits beside the top bar. */
    const fit = (lines: string[]) => lines.find((l) => (l.length * PITCH + 1.4) * lay.type <= lay.side) ?? "";
    const footage = (duration: number) => {
      const frame = videoRegistry.get(CAMERA_ORDER[0]);
      const size = `${frame?.videoWidth || DEFAULT_FRAME.width}\u00D7${frame?.videoHeight || DEFAULT_FRAME.height}`;
      return fit([`${CAMERA_ORDER.length} CAM \u00B7 ${size} \u00B7 ${duration.toFixed(1)} S`, `${CAMERA_ORDER.length} CAM \u00B7 ${size}`, `${CAMERA_ORDER.length} CAM`]);
    };
    const scan = () => {
      if (!triangles) {
        for (const o of getRoomMeshes()) {
          const g = (o as THREE.Mesh).geometry;
          triangles += (g.index ? g.index.count : (g.attributes.position?.count ?? 0)) / 3;
        }
      }
      // (length, width, height: the figures the dimension lines put on the room itself)
      const size = roomSize();
      const mesh = triangles >= 1e6 ? `${(triangles / 1e6).toFixed(1)}M TRI` : `${Math.round(triangles / 1e3)}K TRI`;
      const room = size ? `${metres(size.length)} \u00D7 ${metres(size.width)} \u00D7 ${metres(size.height)} M` : "";
      if (!triangles) return fit(room ? [`LIDAR SCAN \u00B7 ${room}`, room] : ["LIDAR SCAN"]);
      return fit(room ? [`LIDAR SCAN \u00B7 ${mesh} \u00B7 ${room}`, `LIDAR \u00B7 ${mesh} \u00B7 ${room}`, `${mesh} \u00B7 ${room}`, mesh] : [`LIDAR SCAN \u00B7 ${mesh}`, mesh]);
    };

    const update = () => {
      const s = useDemoStore.getState();
      const el = root.current;
      if (!el || (s.phase !== "running" && s.phase !== "ended")) return;
      const e = s.elapsed;
      const W = el.clientWidth;
      const H = el.clientHeight;
      if (W !== lay.W || H !== lay.H) layout(W, H);
      const st = consoleAt(e);
      const replay = useReplayStore.getState();
      const T = replay.currentTime;
      const on = st.chrome > 0.002;

      // ---- the strip's canvas takes what its labels leave (they are set once their font is there)
      show(strip.current, on);
      text(until.current, formatClock(replay.duration, false).replace(/^0/, ""));
      if (ticks.current && on) {
        const tw = ticks.current.clientWidth;
        const th = ticks.current.clientHeight;
        if (tw !== lay.ticksW || th !== lay.ticksH) {
          lay.ticksW = tw;
          lay.ticksH = th;
          ticks.current.width = Math.round(tw * lay.dpr);
          ticks.current.height = Math.round(th * lay.dpr);
        }
      }

      // ---- beside the top bar: the stage (and how far through the stages), the incident; the picture's own figures
      show(flankLeft.current, on && lay.flanks);
      show(flankRight.current, on && lay.flanks);
      if (on && lay.flanks) {
        const k = stageAt(e);
        text(stage.current, `${String(k + 1).padStart(2, "0")} ${STAGES[k].name}`);
        pip.current.forEach((p, i) => state(p, i < k ? "done" : i === k ? "now" : ""));
        text(facts.current, e < BEAT.reveal ? footage(replay.duration) : scan());
        if (flankLeft.current) flankLeft.current.style.opacity = st.chrome.toFixed(3);
        if (flankRight.current) flankRight.current.style.opacity = st.chrome.toFixed(3);
      }

      // ---- him and the cameras at the shown moment
      // (nobody while the script has him out of the picture: the replay is wound back under the empty room then,
      // and his track read at that pace is figures racing and lamps flashing. Nobody either until he comes into
      // the incident; from then the cameras lock on, as at the first lock.)
      const sample = st.out ? null : subjectSample(DEMO_SUBJECT, T);
      const sources = sample ? recordingSources(T) : null;
      const line = demoLook.pathLine;
      const entry = !sample ? 0 : line ? easeOut(span(T, line.times[0], line.times[0] + ENTRY_LOCK)) : 1;
      const found = st.found.map((v) => v * entry);
      const frame: Frame = { e, st, T, at: sample ? [sample.position[0], sample.position[2]] : null, found, cameras: [], walked: 0, speed: 0, course: 0 };
      const range: number[] = [];
      CAMERA_ORDER.forEach((id: CameraId, i) => {
        const pose = replay.cameraPoses[id];
        const yaw = (pose.yaw * Math.PI) / 180;
        frame.cameras.push({
          x: pose.position[0],
          z: pose.position[2],
          // (a pose looks along (-sin yaw, -cos yaw); on the map +z is to the right and +x up)
          angle: Math.atan2(Math.sin(yaw), -Math.cos(yaw)),
          half: Math.atan(Math.tan((pose.fov * Math.PI) / 360) * CCTV_ASPECT),
          has: (sources?.[id] ?? 0) * found[i],
        });
        range.push(sample ? Math.hypot(pose.position[0] - sample.position[0], pose.position[1] - sample.position[1] - CHEST, pose.position[2] - sample.position[2]) : 0);
      });
      if (line && sample) {
        frame.walked = alongAt(line, T);
        frame.speed = Math.max(0, alongAt(line, T + 0.2) - alongAt(line, T - 0.2)) / 0.4;
        const a = pointAt(line, frame.walked - 0.12, { x: 0, y: 0 });
        const b = pointAt(line, frame.walked + 0.12, { x: 0, y: 0 });
        // (x, y here: the floor's x and z; on the map z runs to the right and x up)
        frame.course = Math.atan2(-(b.x - a.x), b.y - a.y);
      }
      const locked = st.found[0] > 0;

      // ---- the cameras' panel
      const camerasOn = lay.panels && st.cameras > 0.004;
      show(cameras.current, camerasOn);
      if (camerasOn && cameras.current) {
        cameras.current.style.opacity = st.cameras.toFixed(3);
        cameras.current.style.transform = `translate3d(0, ${(st.rise * 0.9).toFixed(3)}em, 0)`;
        CAMERA_ORDER.forEach((_, i) => {
          const has = frame.cameras[i].has > SEEN;
          const known = found[i] > 0;
          flag(lamps.current[i], has);
          flag(ranges.current[i], has);
          text(ranges.current[i], known ? (range[i] * Math.min(1, found[i] * 1.4)).toFixed(2) : "\u2014");
          const bar = bars.current[i];
          if (!bar) return;
          // (the range, in segments from the left; or, while this camera has nobody to range, the block that runs along the bar)
          const searching = st.search >= 0 && found[i] <= 0;
          const head = Math.floor(((st.search + 1 - i * SEARCH_LAG) % 1) * (SEGMENTS + SEARCH_BLOCK));
          const from = searching ? Math.max(0, head - SEARCH_BLOCK) : 0;
          const to = searching ? Math.min(SEGMENTS, head) : known ? Math.min(SEGMENTS, Math.round((range[i] * found[i]) / SEGMENT_M)) : 0;
          // (every segment, every frame: what is lit is read off the elements, so nothing stays lit that this did not light)
          for (let k = 0; k < SEGMENTS; k++) flag(bar.children[k], k >= from && k < to);
          bar.style.opacity = has ? "1" : searching ? "0.7" : "0.45";
        });
      }

      // ---- the subject's panel: his state, his figures (once the picture is the 3D view), the map
      const personOn = lay.panels && st.person > 0.004;
      show(person.current, personOn);
      if (personOn && person.current) {
        person.current.style.opacity = st.person.toFixed(3);
        person.current.style.transform = `translate3d(0, ${(st.rise * 0.9).toFixed(3)}em, 0)`;
        // (nobody at the shown moment: searched for while the cameras look for him, else out of their view)
        const mode = !locked || (!sample && st.search >= 0) ? "search" : !sample ? "away" : sample.status === "tracked" ? "tracked" : "estimated";
        state(status.current, mode);
        text(statusText.current, mode === "search" ? "SEARCHING" : mode === "away" ? "NOT IN VIEW" : mode === "tracked" ? "TRACKED" : "ESTIMATED");
        if (statusDot.current) statusDot.current.style.opacity = mode === "search" && Math.floor(e * 4) % 2 ? "0.25" : "1";
        show(figures.current, st.figures, "grid");
        if (st.figures) {
          chips.current.forEach((c, i) => flag(c, frame.cameras[i].has > SEEN));
          text(speed.current, sample && line ? frame.speed.toFixed(1) : "\u2014");
          // (0 = north: the room's -z; east, +x, is 90)
          const bearing = ((Math.atan2(Math.sin(frame.course), Math.cos(frame.course)) * 180) / Math.PI + 180 + 360) % 360;
          text(heading.current, sample && line ? `${String(Math.round(bearing) % 360).padStart(3, "0")}\u00B0` : "\u2014");
          text(walked.current, sample && line ? frame.walked.toFixed(1) : "\u2014");
        }
        const ctx = map.current?.getContext("2d");
        if (ctx && lay.mapW > 0) drawMap(ctx, lay.mapW, lay.mapH, lay.dpr, lay.em, frame);
      }

      // ---- the strip: cameras that have him through the incident, and the shown moment
      if (on && ticks.current && lay.ticksW > 0) {
        if (!cover && Math.floor(e * 2) !== coverTried) {
          coverTried = Math.floor(e * 2);
          const n = Math.max(2, Math.round(replay.duration / TICK));
          const counts = new Uint8Array(n);
          let any = false;
          for (let i = 0; i < n; i++) {
            const at = recordingSources(((i + 0.5) * replay.duration) / n);
            for (const id of CAMERA_ORDER) if ((at[id] ?? 0) > SEEN) counts[i]++;
            any ||= counts[i] > 0;
          }
          if (any) cover = counts;
        }
        if (strip.current) strip.current.style.opacity = st.chrome.toFixed(3);
        const ctx = ticks.current.getContext("2d");
        // (the wall's lead-in is earlier footage: the strip is at that footage's moment while it is what the wall shows)
        if (ctx) drawStrip(ctx, lay.ticksW, lay.ticksH, lay.dpr, cover, replay.duration, leadInOpen() ? clockAt(e) : incidentTime(e), rateAt(e), e, T);
      }
    };
    sync.current = update;
    return addAfterEffect(update);
  }, []);
  useLayoutEffect(() => sync.current());

  return (
    <div ref={root} className="pointer-events-none absolute inset-0">
      {/* beside the brand: the stage of the pipeline, how far through its stages, the incident */}
      <div ref={flankLeft} className={`absolute -translate-y-1/2 items-center text-slate-400 ${TYPE}`} style={{ display: "none" }}>
        <span ref={stage} className="flex h-[1.9em] items-center justify-center bg-cyan-300 pr-[0.7em] pl-[0.8em] font-bold text-ink-950" style={{ minWidth: `${STAGE_EM.toFixed(2)}em` }} />
        <span ref={pips} className="ml-[0.9em] gap-[0.3em]">
          {STAGES.map((s, i) => (
            <span
              key={s.name}
              ref={(el) => {
                pip.current[i] = el;
              }}
              className="h-[0.55em] w-[0.55em] border border-cyan-300/45 data-[state=done]:border-transparent data-[state=done]:bg-cyan-300/55 data-[state=now]:border-transparent data-[state=now]:bg-cyan-300"
            />
          ))}
        </span>
        <span ref={incident} className="ml-[0.9em]">
          {INCIDENT}
        </span>
      </div>
      {/* beside the clock: what the picture is made of */}
      <div ref={flankRight} className={`absolute -translate-y-1/2 items-center text-slate-300 ${TYPE}`} style={{ display: "none" }}>
        <span className="mr-[0.7em] h-[0.55em] w-[0.55em] bg-cyan-300" />
        <span ref={facts} />
      </div>

      {/* the cameras: has it him, how far from him is it, how is its recording set against the others */}
      <div ref={cameras} className={PANEL} style={{ display: "none" }}>
        <Corners />
        <div className={HEAD}>
          <span className={HEAD_MARK} />
          <span className="font-bold text-slate-50">Cameras</span>
          <span className={`ml-auto text-[0.8em] ${NOTE}`}>Range to subject</span>
        </div>
        {CAMERAS.map((c, i) => (
          <div key={c.id} className="border-t border-cyan-300/10 px-[1.1em] pt-[0.55em] pb-[0.5em] first:border-t-0">
            <div className="flex h-[1.1em] items-center">
              <span
                ref={(el) => {
                  lamps.current[i] = el;
                }}
                className="h-[0.72em] w-[0.72em] shrink-0 border border-cyan-300/55 data-on:border-cyan-300 data-on:bg-cyan-300 data-on:shadow-[0_0_0.8em_rgba(83,234,253,0.75)]"
              />
              <span className="ml-[0.7em] font-bold text-slate-50">{c.number}</span>
              <span className={`ml-[0.9em] text-[0.8em] ${NOTE}`}>{c.where}</span>
              <span
                ref={(el) => {
                  ranges.current[i] = el;
                }}
                className="ml-auto font-bold text-slate-500 data-on:text-cyan-300"
              />
              <span className={`ml-[0.35em] text-[0.8em] ${NOTE}`}>m</span>
            </div>
            <div className="mt-[0.45em] flex h-[0.6em] items-center pl-[1.42em]">
              <div
                ref={(el) => {
                  bars.current[i] = el;
                }}
                className="flex h-full w-[17em] gap-[0.14em]"
              >
                {Array.from({ length: SEGMENTS }, (_, k) => (
                  <span key={k} className="h-full flex-1 bg-cyan-300/15 data-on:bg-cyan-300" />
                ))}
              </div>
              <span className={`ml-auto text-[0.78em] ${NOTE}`}>
                Sync {(offsets[c.id] ?? 0) < 0 ? "\u2212" : "+"}
                {Math.abs(offsets[c.id] ?? 0).toFixed(3)} s
              </span>
            </div>
          </div>
        ))}
      </div>

      {/* the subject: his state, which cameras have him, his figures, the room from above */}
      <div ref={person} className={PANEL} style={{ display: "none" }}>
        <Corners />
        <div className={HEAD}>
          <span className={HEAD_MARK} />
          <span className="font-bold text-slate-50">{SUBJECT}</span>
          <span
            ref={status}
            className="ml-auto flex h-[1.5em] items-center border border-slate-500 px-[0.6em] text-[0.8em] font-bold text-slate-300 data-[state=estimated]:border-cyan-300 data-[state=estimated]:text-cyan-300 data-[state=tracked]:border-cyan-300 data-[state=tracked]:bg-cyan-300 data-[state=tracked]:text-ink-950"
          >
            <span ref={statusDot} className="mr-[0.55em] h-[0.5em] w-[0.5em] bg-current" />
            <span ref={statusText} />
          </span>
        </div>
        <div ref={figures} className="grid-cols-[1.14fr_1fr_1fr_1fr] border-b border-cyan-300/20 px-[1.1em] pt-[0.8em] pb-[0.85em]" style={{ display: "none" }}>
          <div>
            <div className={`text-[0.78em] ${NOTE}`}>In view</div>
            <div className="mt-[0.7em] flex h-[1.7em] items-center gap-[0.25em]">
              {CAMERAS.map((c, i) => (
                <span
                  key={c.id}
                  ref={(el) => {
                    chips.current[i] = el;
                  }}
                  className="flex h-[1.5em] w-[1.3em] items-center justify-center border border-cyan-300/35 pl-[0.1em] text-[0.82em] font-bold text-slate-500 data-on:border-cyan-300 data-on:bg-cyan-300 data-on:text-ink-950"
                >
                  {Number(c.number.replace(/\D+/g, ""))}
                </span>
              ))}
            </div>
          </div>
          {(
            [
              ["Speed", speed, "m/s"],
              ["Heading", heading, ""],
              ["Walked", walked, "m"],
            ] as const
          ).map(([name, ref, unit]) => (
            <div key={name}>
              <div className={`text-[0.78em] ${NOTE}`}>{name}</div>
              <div className="mt-[0.7em] flex h-[1.7em] items-baseline">
                <span ref={ref} className="text-[1.7em] font-bold tracking-[0.02em] text-slate-50" />
                {unit && <span className={`ml-[0.45em] text-[0.78em] ${NOTE}`}>{unit}</span>}
              </div>
            </div>
          ))}
        </div>
        <div className="px-[1.1em] py-[0.7em]">
          <canvas ref={map} className="block" />
        </div>
      </div>

      {/* the incident's seconds: cameras that have him at each, and where the replay is */}
      <div ref={strip} className={`absolute items-center text-slate-400 ${TYPE}`} style={{ display: "none" }}>
        <span className="font-bold text-cyan-300">Cam coverage</span>
        <span className="ml-[1.1em]">0:00</span>
        <canvas ref={ticks} className="mx-[0.9em] h-full min-w-0 flex-1" />
        <span ref={until} />
      </div>
    </div>
  );
}
