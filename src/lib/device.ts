/**
 * Which site this visitor gets. A phone gets the touch viewer (src/ar), everything else the dashboard.
 * ?desktop forces the dashboard, ?ar the phone viewer.
 */
const query = () => new URLSearchParams(window.location.search);

/** A phone by its hardware: a touch screen whose short side is under 820 px. */
export function isPhoneDevice(): boolean {
  return !!window.matchMedia?.("(pointer: coarse)").matches && Math.min(window.screen.width, window.screen.height) < 820;
}

/** The phone site is what this visit is for (the hardware, or ?ar; not with ?desktop). */
export function wantsPhoneSite(): boolean {
  const q = query();
  return !q.has("desktop") && (q.has("ar") || isPhoneDevice());
}

/**
 * The phone site's DEMO: the walkthrough needs the dashboard's whole scene (the four recordings, the cameras,
 * the director), so it is played by the dashboard app, full screen, and the visitor is brought back to the
 * phone viewer when it is over. On a phone there is one walkthrough, the second cut.
 */
export function phoneDemo(): boolean {
  return wantsPhoneSite() && query().has("demo");
}

/** The address of the phone site's demo, and of the phone viewer to return to (same page, the other query). */
export function phoneDemoUrl(): string {
  const q = query();
  q.set("demo", "2");
  return `${window.location.pathname}?${q}`;
}
export function phoneViewerUrl(): string {
  const q = query();
  q.delete("demo");
  const rest = q.toString();
  return rest ? `${window.location.pathname}?${rest}` : window.location.pathname;
}
