import type { Vec3 } from "../../types/security";

/** Spacing of a path's points (m). */
export const PATH_STEP = 0.05;

/** The subject's smoothed path across the floor: one point every PATH_STEP metres, and the incident time at each. */
export interface PathLine {
  line: Vec3[];
  times: number[];
  /** Metres from its first point to its last. */
  length: number;
}

/** Metres along the path at incident time t. */
export function alongAt(b: PathLine, t: number) {
  const { times } = b;
  if (t <= times[0]) return 0;
  let lo = 0;
  let hi = times.length - 1;
  if (t >= times[hi]) return b.length;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t) lo = mid;
    else hi = mid;
  }
  return Math.min(b.length, (lo + (t - times[lo]) / Math.max(times[hi] - times[lo], 1e-6)) * PATH_STEP);
}

/** The point s metres along the path, on the floor: its x and z (as `out`'s x and y). */
export function pointAt<P extends { x: number; y: number }>(b: PathLine, s: number, out: P): P {
  const f = Math.min(Math.max(s / PATH_STEP, 0), b.line.length - 1);
  const i = Math.min(Math.floor(f), b.line.length - 2);
  const a = b.line[i];
  const c = b.line[i + 1];
  out.x = a[0] + (c[0] - a[0]) * (f - i);
  out.y = a[2] + (c[2] - a[2]) * (f - i);
  return out;
}
