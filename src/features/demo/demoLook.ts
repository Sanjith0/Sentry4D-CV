import type { PathLine } from "./pathLine";

/**
 * What the demo walkthrough asks of the renderers this frame. Plain mutable fields: the director writes
 * them before the scene's own per-frame work, render code reads them, nothing re-renders.
 */
export const demoLook = {
  /** The walkthrough owns the viewport (camera, room build, time). */
  active: false,
  /** 0..1: cyan hologram over the whole reconstructed body. */
  hologram: 0,
  /** Hologram only: the textured body is not drawn. */
  hideBody: false,
  /** 0: the hologram is a flat tint (as on the footage cut-out), 1: scan lines, rim light and a sweeping band. */
  holoStyle: 0,
  /** 0..1: the hologram is white instead of cyan. */
  holoWhite: 0,
  /** World height of the hologram's bright band. */
  holoBand: -10,
  /** 0..1: the body is being built as a dot matrix (LookState.dots); -1: it is not. */
  dots: -1,
  /** The scene's own floating tags on the subject are left out (the overlay labels it instead). */
  hideTags: false,
  /** The scene's own tag on the subject is moved up by this many pixels (seen from far it would sit on him). */
  tagLift: 0,
  /** The scene's own trail of the subject's last seconds is left out (the whole path is on the floor instead). */
  hideTrail: false,
  /** The subject (body, footage, ring, tag, trail, carried chair) and the cameras' status on him are left out. */
  hideSubject: false,
  /** The subject's whole path on the floor: share of its length drawn, strength, and its labels (all 0..1). */
  path: { draw: 0, alpha: 0, labels: 0, follow: false, trail: false },
  /**
   * What the path component found, for the overlay: metres drawn so far and in all, first and last observation
   * (s), the longest stop (seconds, and since when), where he came in and where he is last seen.
   */
  pathInfo: { drawn: 0, length: 0, start: 0, end: 0, dwell: 0, dwellFrom: 0, entry: [0, 0, 0] as [number, number, number], exit: [0, 0, 0] as [number, number, number] },
  /** The path itself, smoothed (Demo 2's console draws it on its map and takes its figures from it); null until it is built. */
  pathLine: null as PathLine | null,
  /** Labels on the path (entry, stop, exit), in viewport pixels (drawn by the overlay). */
  marks: [0, 1, 2].map(() => ({ on: false, x: 0, y: 0, text: "" })),
  /** 0..1: the cameras' coverage volumes unfold (1 = as the viewer draws them). */
  coverage: 1,
  /** 0..1: the cameras' labels in the scene (1 = as the viewer draws them). */
  cameraTags: 1,
  /** The cameras' labels give their name only, not what they see of the subject. */
  plainCameraTags: false,
  /** 0..1: the scene's own dashed sight lines from the observing cameras to the subject (1 = as the viewer draws them). */
  sightLines: 1,
  /** The recordings are not on screen: leave the <video> elements alone instead of seeking them. */
  holdVideos: false,
  /**
   * The recordings play by themselves and the walkthrough only steers them: performance.now() when it last
   * set the incident time (0 otherwise). That time is as old as the frame it was set on; the feeds add what
   * has passed since, so a frame that takes long does not have them sought back to it.
   */
  liveAt: 0,
  /** Tracking bracket around the subject, in viewport pixels (drawn by the overlay); lock 0..1: closing in. */
  bracket: { on: false, lock: 0, x: 0, top: 0, bottom: 0, text: "", sub: "" },
  /**
   * Demo 2: the label on the exit the forecast points at (written by Demo2Scene from the fused track, drawn by
   * the overlay): where (viewport pixels), what it says, 0..1 how much of it is there. And the forecast itself,
   * for the console's map: his speed (m/s) and heading (rad, 0 = +z) over the last half second, and 0..1 how
   * much of the arrow and of the route to the exit the scene shows.
   */
  forecast: { exitOn: false, ex: 0, ey: 0, exitText: "", exitAlpha: 0, speed: 0, heading: 0, arrow: 0, route: 0 },
  /**
   * Demo 2: the room's dimension lines (placed by Demo2Scene from the room's box, drawn by Demo2Dimensions), in
   * viewport pixels. `on`: any of them is there; `height`: the viewport's (their strokes are sized by it). Per
   * line: `alpha` 0..1, how much of it is there (0 too while an end of it is behind the viewpoint); it runs
   * from (ax, ay) to (bx, by), beside the edge of the room it measures, whose two ends are at (px, py) and
   * (qx, qy); `value`: that edge's length (m); `drawn` 0..1: how much of the line is traced; `settle` 1..0:
   * just after it has arrived.
   */
  dims: {
    on: false,
    height: 0,
    lines: [0, 1, 2].map(() => ({ alpha: 0, ax: 0, ay: 0, bx: 0, by: 0, px: 0, py: 0, qx: 0, qy: 0, value: 0, drawn: 0, settle: 0 })),
  },
  /** Demo time the scene was last set to (recording waits for this to match the requested step). */
  applied: -1,
};
