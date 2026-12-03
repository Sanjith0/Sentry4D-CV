import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { addAfterEffect } from "@react-three/fiber";
import { demoLook } from "./demoLook";
import { clamp01, span } from "./demoScript";
import { useLabelObstacle } from "./labelFit";
import { metres } from "./roomSize";
import { useDemoStore } from "./useDemoStore";

/** The lines' tones: white on the room's cyan wireframe, the console's accent where a line is being traced. */
const WHITE = "241,245,249";
const CYAN = "83,234,253";
const SHADE = "rgba(2,6,12,0.7)";

/** A dimension line is this thick (share of the picture's height; px at least), a witness line this much of that. */
const STROKE = [1 / 360, 1.5] as const;
const WITNESS_STROKE = 0.6;
/** Behind every line, this much wider on either side (px): a shade, so that it reads on the lit wireframe too. */
const SHADE_PAD = 3;
/**
 * A witness line starts this far off the corner it belongs to and ends this far past the dimension line
 * (shares of the picture's height).
 */
const WITNESS_GAP = 0.008;
const WITNESS_PAST = 0.011;
/**
 * The arrowhead at either end of a dimension line, its tip on the witness line: its length and half its
 * width (shares of the picture's height).
 */
const ARROW = [0.0165, 0.0052] as const;
/** The line itself ends this far inside its arrowhead (share of its length): the tip stays the arrowhead's own. */
const ARROW_INSET = 0.7;
/** The point that traces a line: its white core and the glow round it (times the line's thickness). */
const HEAD = [1.5, 4.5] as const;
/** A line's figure comes in as the point nears it: over this share of the line, up to where it reaches the plate. */
const FIGURE_IN = 0.12;
/** A figure swells by this much as its line arrives, and its frame lights up. */
const FIGURE_POP = 0.07;

/** A figure: the console's fixed pitch, heavier and larger, on a plate that hides the line under it. */
const FIGURE =
  "absolute top-0 left-0 flex items-baseline border bg-ink-950/85 px-[0.6em] py-[0.42em] font-console leading-none font-bold tracking-[0.06em] whitespace-pre text-slate-50 tabular-nums";
const FIGURE_SIZE = "clamp(11px, min(2.1vh, 2.4vw), 30px)";
const INDEX = [0, 1, 2] as const;
/**
 * The lines stop short of the overlay's top bar (the brand, the clock, the console's two lines beside them):
 * in a very wide window the room's far corner is still under that bar when the lines get to it, and they
 * come out from under it as the viewport flies on.
 */
const UNDER_TOP_BAR = "inset(5.6vh 0 0 0)";

/**
 * DEMO 2: the room's dimension lines, over the picture. Where they are comes from the scene (Demo2Scene, in
 * demoLook.dims: the lines stand in the room, this draws them where the viewport sees them): per line a
 * dimension line traced from one end to the other by a bright point, a witness line from either end of the
 * edge it measures, an arrowhead where they meet, and its figure in metres half way along, which counts
 * along with the trace and stops on the edge's length. Written straight to the elements after every frame of
 * the viewport, as the overlay's other parts are.
 */
export function Demo2Dimensions() {
  const svg = useRef<SVGSVGElement>(null);
  const groups = useRef<(SVGGElement | null)[]>([]);
  const shades = useRef<(SVGPathElement | null)[]>([]);
  const witnesses = useRef<(SVGPathElement | null)[]>([]);
  const strokes = useRef<(SVGPathElement | null)[]>([]);
  const arrows = useRef<(SVGPathElement | null)[]>([]);
  const glows = useRef<(SVGCircleElement | null)[]>([]);
  const cores = useRef<(SVGCircleElement | null)[]>([]);
  const height = useRef<HTMLDivElement>(null);
  const width = useRef<HTMLDivElement>(null);
  const length = useRef<HTMLDivElement>(null);
  // (the cameras' labels in the scene make way for the figures)
  useLabelObstacle(height);
  useLabelObstacle(width);
  useLabelObstacle(length);
  const sync = useRef<() => void>(() => {});

  useEffect(() => {
    const figures = [height, width, length];
    const n = (v: number) => v.toFixed(1);
    const update = () => {
      const s = useDemoStore.getState();
      const el = svg.current;
      if (!el || (s.phase !== "running" && s.phase !== "ended")) return;
      const d = demoLook.dims;
      el.style.display = d.on ? "" : "none";
      const H = d.height;
      const stroke = Math.max(STROKE[1], H * STROKE[0]);
      INDEX.forEach((i) => {
        const l = d.lines[i];
        const figure = figures[i].current;
        const len = Math.hypot(l.bx - l.ax, l.by - l.ay);
        const on = d.on && l.alpha > 0.002 && l.drawn > 0 && len > 1;
        const group = groups.current[i];
        if (group) {
          group.style.display = on ? "" : "none";
          group.style.opacity = l.alpha.toFixed(3);
        }
        if (figure) figure.style.display = on ? "" : "none";
        if (!on) return;
        const arrived = l.drawn >= 0.999;
        // along the line; the point that traces it
        const ux = (l.bx - l.ax) / len;
        const uy = (l.by - l.ay) / len;
        const tx = l.ax + (l.bx - l.ax) * l.drawn;
        const ty = l.ay + (l.by - l.ay) * l.drawn;
        // the line itself: from inside the arrowhead at its start to the point, or into the arrowhead at its end
        const long = H * ARROW[0];
        const wide = H * ARROW[1];
        const inset = Math.min(long * ARROW_INSET, len / 3);
        const reached = len * l.drawn;
        const to = arrived ? len - inset : reached;
        const main = to > inset ? `M${n(l.ax + ux * inset)} ${n(l.ay + uy * inset)}L${n(l.ax + ux * to)} ${n(l.ay + uy * to)}` : "";
        let heads = "";
        let side = "";
        // an end of the line: the witness line from the room's corner there, and the arrowhead whose tip is on it
        // (`way`: 1 if it points along the line)
        const end = (x: number, y: number, cx: number, cy: number, way: number) => {
          const reach = Math.hypot(x - cx, y - cy);
          if (reach > 1) {
            const wx = (x - cx) / reach;
            const wy = (y - cy) / reach;
            const from = Math.min(H * WITNESS_GAP, reach * 0.4);
            side += `M${n(cx + wx * from)} ${n(cy + wy * from)}L${n(x + wx * H * WITNESS_PAST)} ${n(y + wy * H * WITNESS_PAST)}`;
          }
          const bx = x - way * ux * long;
          const by = y - way * uy * long;
          heads += `M${n(x)} ${n(y)}L${n(bx - uy * wide)} ${n(by + ux * wide)}L${n(bx + uy * wide)} ${n(by - ux * wide)}Z`;
        };
        end(l.ax, l.ay, l.px, l.py, -1);
        if (arrived) end(l.bx, l.by, l.qx, l.qy, 1);
        const shade = shades.current[i];
        if (shade) {
          shade.setAttribute("d", main + side + heads);
          shade.style.strokeWidth = `${(stroke + 2 * SHADE_PAD).toFixed(2)}px`;
        }
        const witness = witnesses.current[i];
        if (witness) {
          witness.setAttribute("d", side);
          witness.style.strokeWidth = `${(stroke * WITNESS_STROKE).toFixed(2)}px`;
        }
        const line = strokes.current[i];
        if (line) {
          line.setAttribute("d", main);
          line.style.strokeWidth = `${stroke.toFixed(2)}px`;
        }
        arrows.current[i]?.setAttribute("d", heads);
        // the tracing point: there while the line is on its way
        const glow = glows.current[i];
        const core = cores.current[i];
        for (const [c, r] of [
          [glow, HEAD[1]],
          [core, HEAD[0]],
        ] as const) {
          if (!c) continue;
          c.style.display = arrived ? "none" : "";
          c.setAttribute("cx", n(tx));
          c.setAttribute("cy", n(ty));
          c.setAttribute("r", (stroke * r).toFixed(2));
        }
        // its figure, half way along: the length traced so far (kept as wide as the figure it stops on)
        if (figure) {
          const final = metres(l.value);
          const value = figure.firstElementChild;
          const now = (arrived ? final : metres(l.value * l.drawn)).padStart(final.length, " ");
          if (value && value.textContent !== now) value.textContent = now;
          const plate = figure.offsetWidth / 2 / len;
          const come = arrived ? 1 : span(l.drawn, 0.5 - plate - FIGURE_IN, 0.5 - plate);
          figure.style.opacity = (l.alpha * come).toFixed(3);
          figure.style.transform = `translate3d(${n((l.ax + l.bx) / 2)}px, ${n((l.ay + l.by) / 2)}px, 0) translate(-50%, -50%) scale(${(1 + FIGURE_POP * l.settle).toFixed(4)})`;
          figure.style.borderColor = `rgba(${CYAN},${(0.45 + 0.55 * clamp01(l.settle * 1.4)).toFixed(3)})`;
          figure.style.boxShadow = l.settle > 0 ? `0 0 ${(0.9 * l.settle).toFixed(3)}em rgba(${CYAN},${(0.55 * l.settle).toFixed(3)})` : "";
        }
      });
    };
    sync.current = update;
    // Runs right after the viewport has drawn its frame, in the same animation frame (see DemoOverlay).
    return addAfterEffect(update);
  }, []);
  useLayoutEffect(() => sync.current());

  return (
    <>
      <svg ref={svg} className="absolute inset-0 h-full w-full" style={{ display: "none", clipPath: UNDER_TOP_BAR }} fill="none" strokeLinecap="round">
        {INDEX.map((i) => (
          <g
            key={i}
            ref={(el) => {
              groups.current[i] = el;
            }}
          >
            <path
              ref={(el) => {
                shades.current[i] = el;
              }}
              stroke={SHADE}
            />
            <path
              ref={(el) => {
                witnesses.current[i] = el;
              }}
              stroke={`rgba(${WHITE},0.6)`}
            />
            <path
              ref={(el) => {
                strokes.current[i] = el;
              }}
              stroke={`rgb(${WHITE})`}
            />
            <path
              ref={(el) => {
                arrows.current[i] = el;
              }}
              fill={`rgb(${WHITE})`}
            />
            <circle
              ref={(el) => {
                glows.current[i] = el;
              }}
              fill={`rgba(${CYAN},0.4)`}
            />
            <circle
              ref={(el) => {
                cores.current[i] = el;
              }}
              fill="#fff"
            />
          </g>
        ))}
      </svg>
      <Figure plate={height} />
      <Figure plate={width} />
      <Figure plate={length} />
    </>
  );
}

/** A line's figure: its value (the plate's first child, written by the update above) and, dimmer, the unit. */
function Figure({ plate }: { plate: RefObject<HTMLDivElement | null> }) {
  return (
    <div ref={plate} className={FIGURE} style={{ display: "none", fontSize: FIGURE_SIZE }}>
      <span />
      <span className="ml-[0.4em] text-[0.78em] font-medium text-slate-400">M</span>
    </div>
  );
}
