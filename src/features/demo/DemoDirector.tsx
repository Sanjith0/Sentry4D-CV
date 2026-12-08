import { useEffect, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { roomConfig } from "../../config/roomConfig";
import { subjects } from "../../config/subjects";
import { videoRegistry } from "../../lib/videoRegistry";
import { buildUniforms, buildWire, prepareBuildSweep, setBuildScripted, setBuildBox } from "../../scene/buildIntro";
import { setCeilingCut } from "../../scene/ceilingClip";
import { setWindowFrames, setWindowGlass, setWindowRise } from "../../scene/windowWallClip";
import { useReplayStore } from "../../store/useReplayStore";
import { useViewStore, type SubjectRenderMode } from "../../store/useViewStore";
import type { CameraId, CameraMode, RoomBounds, Vec3 } from "../../types/security";
import { peekTexture, pinTexture, unpinAll, useAppearanceStore } from "../reconstruction/useAppearanceStore";
import { useAvatarStore } from "../reconstruction/useAvatarStore";
import { subjectSample } from "../sentry/SceneActors";
import { evidenceAt } from "../sentry/useEvidence";
import { demoLook } from "./demoLook";
import { CAMERA_ORDER, DEMO_CLIP, DEMO_SUBJECT, END_HOLD_SECONDS, type Crop } from "./demoScript";
import { closeLeadIn, leadInFaltered, leadInOpen, leadInRolling, leadInSettled, leadInState, openLeadIn, playLeadIn, stepLeadIn } from "./leadIn";
import { activeScript } from "./scripts";
import { recordingSources } from "./recordingSources";
import { useDemoStore, type DemoVariant } from "./useDemoStore";

/** Viewer state the walkthrough changes, put back when it ends. */
interface Snapshot {
  time: number;
  playing: boolean;
  speed: number;
  selected: CameraId | null;
  mode: CameraMode;
  xray: boolean;
  showCoverage: boolean;
  showCeiling: boolean;
  showMarkers: boolean;
  cleanWindows: boolean;
  trackingDiagnostics: boolean;
  subjectRenderMode: SubjectRenderMode;
}

const FALLBACK_BOUNDS: RoomBounds = { min: [-2.4, 0, -6.78], max: [2.4, 3.13, 6.78], size: [4.8, 3.13, 13.56], center: [0, 1.56, 0] };
const DEG = Math.PI / 180;
const AXIS_Z = new THREE.Vector3(0, 0, 1);
const roll = new THREE.Quaternion();
const point = new THREE.Vector3();
const subjectMeta = subjects.find((s) => s.id === DEMO_SUBJECT);

/**
 * The subject's feet at incident time t for the camera to aim at: a Gaussian average over nearby moments
 * (±SMOOTH_REACH s of incident time), so his step-to-step sway and the track's jitter do not shake the camera
 * when it follows him, above all while the replay runs several times faster than real time. Null if absent at t.
 */
const SMOOTH_REACH = 0.5;
const SMOOTH_TAPS = 9;
function smoothedSubject(t: number): Vec3 | null {
  if (!subjectSample(DEMO_SUBJECT, t)) return null;
  const acc: Vec3 = [0, 0, 0];
  let wsum = 0;
  for (let i = 0; i < SMOOTH_TAPS; i++) {
    const dt = SMOOTH_REACH * ((2 * i) / (SMOOTH_TAPS - 1) - 1);
    const st = subjectSample(DEMO_SUBJECT, t + dt);
    if (!st) continue;
    const w = Math.exp(-0.5 * (dt / (SMOOTH_REACH / 2)) ** 2);
    for (let k = 0; k < 3; k++) acc[k] += w * st.position[k];
    wsum += w;
  }
  return [acc[0] / wsum, acc[1] / wsum, acc[2] / wsum];
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
const frames = async (n: number) => {
  for (let i = 0; i < n; i++) await nextFrame();
};
async function until(test: () => boolean, timeoutMs: number) {
  const t0 = performance.now();
  while (!test() && performance.now() - t0 < timeoutMs) await nextFrame();
  return test();
}
/** `job` over every item, at most `limit` of them under way at a time; results in the items' order. */
async function pooled<T, R>(items: readonly T[], limit: number, job: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await job(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}
/** Footage frames asked for at a time while the walkthrough loads (several hundred in all). */
const FRAMES_AT_ONCE = 48;

/** The recordings sit on the frame of the shown time (or cannot play in this browser at all). */
function videosSettled(masterTime: number) {
  const offsets = useReplayStore.getState().cameraOffsets;
  for (const id of CAMERA_ORDER) {
    const v = videoRegistry.get(id);
    if (!v || v.error) continue;
    if (v.seeking || v.readyState < 2) return false;
    const target = masterTime + (offsets[id] ?? 0);
    if (target >= 0 && target <= v.duration - 0.05 && Math.abs(v.currentTime - target) > 0.045) return false;
  }
  return true;
}

/**
 * Where the recordings are (incident time), while they play near incident time `near`: the slowest of them,
 * but no more than BUNCH behind the fastest (one that hangs does not hold the others up). Null if none can play.
 */
const BUNCH = 0.3;
function recordingsTime(near: number): number | null {
  const offsets = useReplayStore.getState().cameraOffsets;
  let slowest = Infinity;
  let fastest = -Infinity;
  for (const id of CAMERA_ORDER) {
    const v = videoRegistry.get(id);
    if (!v || v.error || v.readyState < 2 || !Number.isFinite(v.duration)) continue;
    const offset = offsets[id] ?? 0;
    if (near + offset < 0 || near + offset > v.duration - 0.5) continue; // (this camera is not recording then: it is parked)
    slowest = Math.min(slowest, v.currentTime - offset);
    fastest = Math.max(fastest, v.currentTime - offset);
  }
  return fastest === -Infinity ? null : Math.max(slowest, fastest - BUNCH);
}
/**
 * The wall's lead-in (DemoScript.LEAD_IN) is started with the recordings, ROLL_IN before the clock. When the
 * clock starts its players must have come at least LEAD_IN_MIN of that way, and no more than LEAD_IN_OVER (s)
 * past it; otherwise the wall opens on the recordings themselves.
 */
const LEAD_IN_MIN = 0.4;
const LEAD_IN_OVER = 0.6;

function takeSnapshot(): Snapshot {
  const r = useReplayStore.getState();
  const v = useViewStore.getState();
  return {
    time: r.currentTime,
    playing: r.isPlaying,
    speed: r.playbackSpeed,
    selected: r.selectedCameraId,
    mode: r.cameraMode,
    xray: r.xrayEnabled,
    showCoverage: v.showCoverage,
    showCeiling: v.showCeiling,
    showMarkers: v.showMarkers,
    cleanWindows: v.cleanWindows,
    trackingDiagnostics: v.trackingDiagnostics,
    subjectRenderMode: v.subjectRenderMode,
  };
}

/** CSS filter on the viewport's canvas (the recordings' exposure through the pass), set only when it changes. */
function setCanvasFilter(canvas: HTMLCanvasElement, filter: string) {
  if (canvas.style.filter !== filter) canvas.style.filter = filter;
}

/** The viewport renders only `crop` of its view, as large as the whole (a view offset); none: all of it. */
function setCrop(camera: THREE.PerspectiveCamera, crop: Crop | undefined, size: { width: number; height: number }) {
  if (crop && crop.zoom > 1.0001 && size.width > 0 && size.height > 0) {
    const w = size.width / crop.zoom;
    const h = size.height / crop.zoom;
    camera.setViewOffset(size.width, size.height, crop.at[0] * (size.width - w), crop.at[1] * (size.height - h), w, h);
  } else if (camera.view?.enabled) camera.clearViewOffset();
}

/**
 * Runs the demo walkthrough from inside the canvas. Every frame, before the scene's own per-frame work,
 * it sets the incident time, the camera, the room build fronts, the ceiling and the subject look from
 * demoScript for the current demo time. While the demo is idle it does nothing.
 */
export function DemoDirector() {
  const phase = useDemoStore((s) => s.phase);
  const gl = useThree((s) => s.gl);
  const get = useThree((s) => s.get);

  const snapshot = useRef<Snapshot | null>(null);
  /** Demo time shown while preparing (warm-up of the looks behind the loading card). */
  const warm = useRef(0);
  /** performance.now() at demo time 0. */
  const clock0 = useRef<number | null>(null);
  const resync = useRef(true);
  /**
   * Behind the loading card (DemoScript.ROLL_IN): the recordings are parked that long before their first
   * frame, then play up to it. T: the incident time shown meanwhile (theirs, once they play), as of `at`;
   * frame: seconds the last frame took.
   */
  const rollIn = useRef<{ T: number; playing: boolean; at: number; frame: number } | null>(null);
  /** Demo time, the script's incident time for it and its pace, on the last frame the recordings played. */
  const last = useRef<{ e: number; T: number; rate: number } | null>(null);

  const apply = (e: number, running: boolean, camera: THREE.PerspectiveCamera, size: { width: number; height: number }) => {
    const replay = useReplayStore.getState();
    const view = useViewStore.getState();
    const manual = useDemoStore.getState().manual;
    const bounds = view.roomBounds ?? FALLBACK_BOUNDS;
    const S = activeScript();

    // ---- the recordings' exposure on the 3D view while it flies between cameras
    setCanvasFilter(gl.domElement, S.cctvFilterAt(e));

    // ---- incident time
    let T = S.incidentTime(e);
    const live = S.videosLive(e);
    if (demoLook.holdVideos === live) {
      demoLook.holdVideos = !live;
      if (live) resync.current = true;
    }
    const lead = running ? null : rollIn.current;
    if (lead) {
      // Behind the loading card: the recordings are parked ahead of their first frame, then play up to it.
      // Nothing is asked of them while they start: the shown time follows them, and the clock starts when
      // they are there (see the lifecycle below).
      if (lead.playing) {
        if (!replay.isPlaying || replay.playbackSpeed !== 1) {
          useReplayStore.setState({ isPlaying: true, playbackSpeed: 1 });
          playLeadIn(); // (the wall's lead-in, in the same instant)
        }
        lead.T = Math.max(lead.T, recordingsTime(lead.T) ?? lead.T);
        const now = performance.now();
        if (lead.at > 0) lead.frame = Math.min((now - lead.at) / 1000, 0.25);
        lead.at = now;
        demoLook.liveAt = now;
        useReplayStore.setState({ currentTime: lead.T });
      } else {
        demoLook.liveAt = 0;
        if (replay.isPlaying) replay.pause();
        if (resync.current || Math.abs(replay.currentTime - lead.T) > 1e-4) replay.seek(lead.T);
        resync.current = false;
      }
      T = lead.T;
    } else if (live && running && !manual) {
      // The recordings are on screen: they play by themselves (faster through the pass of the cameras) and
      // the clock only steers them. They are sought when they come on screen, and if the script's own time
      // jumps. (A frame that took long is no jump: they played on meanwhile and are where the clock is. The
      // pace may step within a frame: anything between the two paces is no jump either.)
      const rate = S.videoRate(e);
      const prev = last.current;
      const ahead = prev ? T - prev.T : 0;
      const dt = prev ? e - prev.e : 0;
      const jumped = prev !== null && (ahead < Math.min(rate, prev.rate) * dt - 0.25 || ahead > Math.max(rate, prev.rate) * dt + 0.25);
      demoLook.liveAt = performance.now(); // (T is this frame's: the feeds count on from here until the next)
      if (!replay.isPlaying || replay.playbackSpeed !== rate) useReplayStore.setState({ isPlaying: true, playbackSpeed: rate });
      if (resync.current || jumped) replay.seek(T);
      else useReplayStore.setState({ currentTime: T });
      resync.current = false;
      last.current = { e, T, rate };
    } else {
      last.current = null;
      demoLook.liveAt = 0;
      if (replay.isPlaying) replay.pause();
      if (live) {
        // stepped: the recordings are seeked to the exact frame
        if (resync.current || Math.abs(replay.currentTime - T) > 1e-4) replay.seek(T);
        resync.current = false;
      } else if (replay.currentTime !== T) useReplayStore.setState({ currentTime: T });
    }

    // ---- the wall's lead-in: its players play by themselves until the wall is through with them
    if (S.LEAD_IN && leadInOpen() && !lead) {
      if (manual) {
        if (e < S.LEAD_IN.until) stepLeadIn(S.LEAD_IN.time + e); // stepped: on the exact frame, like the recordings
      } else if (!running || e >= S.LEAD_IN.until || leadInFaltered()) closeLeadIn();
    }

    // ---- camera
    const here = subjectSample(DEMO_SUBJECT, T);
    const aimAt = here ? smoothedSubject(T) : null;
    const frozen = subjectSample(DEMO_SUBJECT, S.FREEZE_TIME);
    const subject: Vec3 = frozen ? frozen.position : [-0.05, bounds.min[1], 0.42];
    const door: Vec3 | undefined = demoLook.pathInfo.length > 0 ? [...demoLook.pathInfo.entry] : undefined;
    const cam = S.cameraAt(e, { poses: replay.cameraPoses, bounds, aspect: size.width / Math.max(size.height, 1), subject, live: aimAt, sources: recordingSources(T), door });
    camera.position.set(cam.p[0], cam.p[1], cam.p[2]);
    if (cam.up) camera.up.set(cam.up[0], cam.up[1], cam.up[2]);
    else camera.up.set(0, 1, 0);
    camera.lookAt(cam.t[0], cam.t[1], cam.t[2]);
    camera.up.set(0, 1, 0);
    if (cam.roll) camera.quaternion.multiply(roll.setFromAxisAngle(AXIS_Z, cam.roll * DEG));
    if (Math.abs(camera.fov - cam.fov) > 1e-4) {
      camera.fov = cam.fov;
      camera.updateProjectionMatrix();
    }
    // a part of that view as large as the whole (the push into a recording, which the wall draws the same way:
    // the same lens and place, so the 3D view stays in register with the recording over it)
    setCrop(camera, cam.crop, size);
    camera.updateMatrixWorld(true);

    // ---- room
    const build = S.buildAt(e, bounds.min[1], bounds.max[1]);
    buildUniforms.uBuildTexY.value = build.texY;
    buildUniforms.uBuildWireY.value = build.wireY;
    buildUniforms.uWireMode.value = build.wireMode;
    buildUniforms.uBuildTime.value = e;
    buildUniforms.uBuildMinY.value = build.minY;
    buildUniforms.uBuildWireGain.value = build.gain;
    buildUniforms.uBuildGridGain.value = build.grid;
    buildUniforms.uBuildLead.value = build.lead;
    // the wireframe over the textured room in a band of the screen (behind a wipe)
    const sweep = build.sweep && build.sweep[2] > 0 ? build.sweep : null;
    if (sweep && buildWire.object) prepareBuildSweep(buildWire.object); // (once: behind the loading card, at a WARM_UP time)
    // (a line is one device pixel wide whatever the picture's size: in a larger picture it is that much
    // thinner, and gets that much more strength; the script's figure is for a picture 720 pixels high)
    if (sweep) buildUniforms.uBuildSweep.value.set(sweep[0], sweep[1], (sweep[2] * gl.domElement.height) / 720, sweep[3] ?? 0);
    else buildUniforms.uBuildSweep.value.set(0, 0, 0, 0);
    if (buildWire.object) buildWire.object.visible = build.texY < 1e5 || sweep !== null; // fully textured, no sweep: no wire passes its shader
    const cutY = bounds.max[1] - roomConfig.ceilingCutOffset;
    setCeilingCut(S.ceilingShown(e, cutY, build.wireY), cutY);
    setWindowFrames(S.windowFramesAt(e));
    setWindowGlass(S.glassWithFrames ? S.windowFramesAt(e) : 1);
    setWindowRise(S.windowRiseAt?.(e, bounds.min[1], bounds.max[1]) ?? null);
    const margin = S.roomMarginAt?.(e) ?? null;
    setBuildBox(margin === null ? null : [bounds.min[0] - margin, bounds.min[2] - margin, bounds.max[0] + margin, bounds.max[2] + margin]);

    // ---- viewer state (only written when it changes)
    const cctv = S.cctvAt(e);
    if (cctv) {
      if (replay.cameraMode !== "cctv" || replay.selectedCameraId !== cctv) replay.viewThroughCamera(cctv);
    } else if (replay.cameraMode !== "orbit" || replay.selectedCameraId !== null) useReplayStore.setState({ cameraMode: "orbit", selectedCameraId: null });
    const look = S.lookStateAt(e);
    if (view.subjectRenderMode !== look.mode) view.setSubjectRenderMode(look.mode);
    if (replay.xrayEnabled !== look.xray) replay.setXray(look.xray);
    const coverage = S.coverageAt(e);
    demoLook.coverage = coverage;
    if (view.showCoverage !== coverage > 0) useViewStore.setState({ showCoverage: coverage > 0 });
    demoLook.hologram = look.hologram;
    demoLook.hideBody = look.hideBody;
    demoLook.holoStyle = look.holoStyle;
    demoLook.holoWhite = look.holoWhite ?? 0;
    demoLook.holoBand = bounds.min[1] + look.holoBand;
    demoLook.dots = look.dots ?? -1;
    demoLook.hideTags = look.hideTags;
    demoLook.hideTrail = look.hideTrail;
    demoLook.hideSubject = look.hideSubject;
    demoLook.tagLift = S.tagLiftAt(e);
    const cameraTags = S.cameraTagsAt?.(e);
    demoLook.cameraTags = cameraTags?.show ?? 1;
    demoLook.plainCameraTags = cameraTags?.plain ?? false;
    demoLook.sightLines = S.sightLinesAt?.(e) ?? 1;
    const path = S.pathAt(e);
    demoLook.path.draw = path.draw;
    demoLook.path.alpha = path.alpha;
    demoLook.path.labels = path.labels;
    demoLook.path.follow = path.follow;
    demoLook.path.trail = !!path.trail;

    // ---- tracking bracket: the fused track's own values, projected into the viewport
    const b = demoLook.bracket;
    b.on = false;
    b.lock = look.bracket;
    if (look.bracket > 0 && here) {
      const [x, y, z] = here.position;
      const height = (subjectMeta?.heightM ?? 1.75) + 0.12;
      point.set(x, y + height, z).project(camera);
      const top = (0.5 - point.y / 2) * size.height;
      const cx = (0.5 + point.x / 2) * size.width;
      point.set(x, y - 0.04, z).project(camera);
      const bottom = (0.5 - point.y / 2) * size.height;
      if (point.z < 1 && bottom > top) {
        b.on = true;
        b.x = (cx + (0.5 + point.x / 2) * size.width) / 2;
        b.top = top;
        b.bottom = bottom;
        b.text = `${subjectMeta?.label ?? "PERSON 01"} \u00B7 X ${x.toFixed(2)} m \u00B7 Z ${z.toFixed(2)} m`;
        // the cameras that see the subject now: the same evidence that lights the markers' TRACKING labels
        const cams = [...(evidenceAt(DEMO_SUBJECT, T)?.observers ?? here.cameras)]
          .map((id) => id.replace("cam", "0"))
          .sort()
          .join(" ");
        b.sub = `${here.speed.toFixed(2)} m/s \u00B7 ${here.status.toUpperCase()}${cams ? ` \u00B7 CAM ${cams}` : ""}`;
      }
    }
    demoLook.applied = e;
  };

  // ---- lifecycle
  useEffect(() => {
    if (phase !== "preparing") return;
    let cancelled = false;
    const alive = () => !cancelled && useDemoStore.getState().phase === "preparing";
    const progress = (p: number) => alive() && useDemoStore.setState({ progress: p });

    const r = useReplayStore.getState();
    const v = useViewStore.getState();
    const S = activeScript();
    snapshot.current ??= takeSnapshot(); // (effects run twice under StrictMode: keep the first, untouched state)
    r.pause();
    v.setCalibrating(false);
    v.setAnnotating(false);
    v.setFocusedFeed(null);
    v.setSyncPanelOpen(false);
    useViewStore.setState({ showMarkers: true, cleanWindows: true, trackingDiagnostics: false });
    setBuildScripted(true);
    demoLook.active = true;
    demoLook.holdVideos = false;
    demoLook.liveAt = 0;
    warm.current = 0;
    clock0.current = null;
    resync.current = true;
    rollIn.current = null;
    last.current = null;
    closeLeadIn();

    (async () => {
      // 1. the room scan and the reconstruction manifests
      await until(() => !alive() || !["checking", "loading"].includes(useViewStore.getState().roomStatus), 90_000);
      progress(0.1);
      await until(() => !alive() || (!["idle", "loading"].includes(useAppearanceStore.getState().loadStatus) && !["idle", "loading"].includes(useAvatarStore.getState().loadStatus)), 15_000);
      if (!alive()) return;
      // (and the captions' font: a caption must not change its face mid-walkthrough; a slow link starts without it)
      if (S.FONTS?.length && document.fonts) await Promise.race([Promise.all(S.FONTS.map((f) => document.fonts.load(f))).catch(() => null), new Promise((res) => setTimeout(res, 4_000))]);
      if (!alive()) return;

      // 2. every footage frame the walkthrough draws, loaded and kept before the clock starts
      const clip = useAppearanceStore.getState().clips[DEMO_CLIP];
      const files: string[] = [];
      if (clip) for (const id of CAMERA_ORDER) for (const f of clip.cameras[id]?.frames ?? []) if (f.file && S.frameWanted(f.masterTime)) files.push(f.file);
      // (A stepped recording waits for every frame anyway: it waits for all of these, and skips the two warm-up steps below.)
      const stepped = useDemoStore.getState().manual;
      let done = 0;
      const textures = await Promise.race([
        pooled(files, FRAMES_AT_ONCE, async (file) => {
          if (cancelled) return null;
          const t = await pinTexture(DEMO_CLIP, file);
          done++;
          if (done % 12 === 0) progress(0.1 + 0.7 * (done / files.length));
          return t;
        }),
        new Promise<null>((res) => setTimeout(() => res(null), stepped ? 180_000 : 30_000)), // slow link: start anyway, frames arrive as they load
      ]);
      if (!alive()) return;
      progress(0.8);
      if (textures && !stepped) {
        // upload now, a few per frame, so no frame of the walkthrough waits for it
        let n = 0;
        for (const t of textures) {
          if (!t) continue;
          gl.initTexture(t);
          if (++n % 48 === 0) {
            await nextFrame();
            if (!alive()) return;
          }
        }
      }
      progress(0.88);

      // 3. draw each look once behind the loading card: shaders compile now, not mid-walkthrough
      for (const e of stepped ? [] : S.WARM_UP) {
        warm.current = e;
        await frames(2);
        if (!alive()) return;
      }
      // 4. the recordings: on their first frame, or (ROLL_IN) parked ahead of it and played up to it
      const T0 = S.incidentTime(0);
      const ahead = !stepped && S.PREP_E === 0 && S.videosLive(0) ? Math.min(S.ROLL_IN ?? 0, T0) : 0;
      const lead = ahead > 0 ? { T: T0 - ahead, playing: false, at: 0, frame: 0 } : null;
      warm.current = S.PREP_E;
      rollIn.current = lead;
      resync.current = true;
      // (the wall's lead-in: its own players, parked as far before their first frame as the recordings are)
      if (S.LEAD_IN && (lead || stepped) && S.LEAD_IN.time >= ahead) openLeadIn(S.LEAD_IN.time - ahead);
      await frames(2);
      progress(0.96);
      await until(() => !alive() || (videosSettled(T0 - ahead) && leadInSettled()), 8_000);
      await frames(2);
      if (!alive()) return;
      // (they did not get there: the wall opens on the recordings themselves; a stepped recording waits for them frame by frame)
      if (!stepped && !leadInSettled()) closeLeadIn();
      if (S.PREP_E !== 0) {
        // the walkthrough opens on the 3D view, not on the recordings: they stay on their first frame (held)
        // while the opening shot is drawn once behind the loading card
        warm.current = 0;
        await frames(2);
        if (!alive()) return;
      }
      let rolled = false;
      if (lead && recordingsTime(lead.T) !== null) {
        lead.playing = true;
        // (handed over a frame ahead: the clock's first frame, the next one, is then the recordings' first)
        const there = () => lead.T >= T0 - 0.004 - 1.5 * lead.frame;
        await until(() => !alive() || there(), (ahead + 4) * 1000);
        if (!alive()) return;
        rolled = there();
      }
      rollIn.current = null;
      last.current = null;
      // (the lead-in's players are started with the recordings: under way by now, all of them, or not used)
      if (!stepped && !(rolled && leadInRolling(LEAD_IN_MIN * ahead, ahead + LEAD_IN_OVER))) closeLeadIn();
      // Rolled in: the clock's zero is the instant the recordings were on the first frame, and they play on
      // untouched. Otherwise (no roll-in, or recordings that would not play): they are sought and started
      // at the clock's first frame.
      if (rolled && lead) clock0.current = lead.at - (lead.T - T0) * 1000;
      resync.current = !rolled;
      useDemoStore.setState({ phase: "running", elapsed: 0, progress: 1 });
    })();

    return () => {
      cancelled = true;
    };
  }, [phase, gl]);

  // The end card holds, then the walkthrough closes itself (not while it is being stepped).
  useEffect(() => {
    if (phase !== "ended" || useDemoStore.getState().manual) return;
    const id = window.setTimeout(() => useDemoStore.getState().stop(), END_HOLD_SECONDS * 1000);
    return () => window.clearTimeout(id);
  }, [phase]);

  // Back to idle: put the viewer back as it was.
  useEffect(() => {
    if (phase !== "idle") return;
    const snap = snapshot.current;
    if (!snap) return;
    snapshot.current = null;
    setCanvasFilter(gl.domElement, "");
    setCrop(get().camera as THREE.PerspectiveCamera, undefined, get().size);
    demoLook.active = false;
    demoLook.hologram = 0;
    demoLook.hideBody = false;
    demoLook.holoStyle = 0;
    demoLook.holoWhite = 0;
    demoLook.dots = -1;
    demoLook.coverage = 1;
    demoLook.hideTags = false;
    demoLook.hideTrail = false;
    demoLook.hideSubject = false;
    demoLook.tagLift = 0;
    demoLook.cameraTags = 1;
    demoLook.plainCameraTags = false;
    demoLook.sightLines = 1;
    demoLook.path.draw = 0;
    demoLook.path.alpha = 0;
    demoLook.path.labels = 0;
    demoLook.path.follow = false;
    demoLook.path.trail = false;
    demoLook.pathInfo.drawn = 0;
    for (const mark of demoLook.marks) mark.on = false;
    demoLook.holdVideos = false;
    demoLook.liveAt = 0;
    demoLook.bracket.on = false;
    demoLook.forecast.exitOn = false;
    demoLook.dims.on = false;
    demoLook.applied = -1;
    rollIn.current = null;
    last.current = null;
    closeLeadIn();
    setBuildScripted(false);
    setWindowFrames(1);
    setWindowGlass(1);
    setWindowRise(null);
    setBuildBox(null);
    unpinAll();
    const bounds = useViewStore.getState().roomBounds ?? FALLBACK_BOUNDS;
    setCeilingCut(snap.showCeiling || snap.mode === "cctv", bounds.max[1] - roomConfig.ceilingCutOffset);
    useViewStore.setState({
      showCoverage: snap.showCoverage,
      showCeiling: snap.showCeiling,
      showMarkers: snap.showMarkers,
      cleanWindows: snap.cleanWindows,
      trackingDiagnostics: snap.trackingDiagnostics,
      subjectRenderMode: snap.subjectRenderMode,
    });
    // One update, so each recording gets exactly one seek, straight to the time the viewer was at
    // (pausing first would seek them to the walkthrough's last time and queue this one behind it).
    useReplayStore.setState((s) => ({
      isPlaying: snap.playing,
      playbackSpeed: snap.speed,
      cameraMode: snap.mode,
      selectedCameraId: snap.selected,
      xrayEnabled: snap.xray,
      currentTime: Math.min(Math.max(snap.time, 0), s.duration),
      seekToken: s.seekToken + 1,
    }));
  }, [phase, gl, get]);

  useFrame((three) => {
    const s = useDemoStore.getState();
    if (s.phase === "idle" || !snapshot.current) return;
    const camera = three.camera as THREE.PerspectiveCamera;
    if (s.phase === "preparing") return apply(warm.current, false, camera, three.size);
    let e = s.elapsed;
    if (s.phase === "running" && !s.manual) {
      const now = performance.now();
      if (clock0.current === null) clock0.current = now;
      const duration = activeScript().DEMO_DURATION;
      e = Math.min(Math.max((now - clock0.current) / 1000, 0), duration);
      useDemoStore.setState(e >= duration ? { elapsed: duration, phase: "ended" } : { elapsed: e });
    }
    apply(e, s.phase === "running", camera, three.size);
  }, -1);

  // Dev / recording handle: step the walkthrough frame by frame.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const handle = {
      start: (opts?: { manual?: boolean; variant?: DemoVariant }) => useDemoStore.getState().start(opts),
      stop: () => useDemoStore.getState().stop(),
      step: (e: number) => useDemoStore.setState({ elapsed: Math.min(Math.max(e, 0), activeScript().DEMO_DURATION) }),
      state: () => {
        const s = useDemoStore.getState();
        // footage frames of the walkthrough that are not loaded (a recording checks this is 0 before its first frame)
        const clip = useAppearanceStore.getState().clips[DEMO_CLIP];
        let framesMissing = 0;
        if (clip) for (const id of CAMERA_ORDER) for (const f of clip.cameras[id]?.frames ?? []) if (f.file && activeScript().frameWanted(f.masterTime) && !peekTexture(DEMO_CLIP, f.file)) framesMissing++;
        return { phase: s.phase, elapsed: s.elapsed, progress: s.progress, duration: activeScript().DEMO_DURATION, variant: s.variant, framesMissing, leadIn: leadInOpen() ? leadInState() : null };
      },
      ready: () => {
        const s = useDemoStore.getState();
        if (s.phase !== "running" && s.phase !== "ended") return false;
        if (Math.abs(demoLook.applied - s.elapsed) > 1e-6) return false;
        return demoLook.holdVideos || (videosSettled(activeScript().incidentTime(s.elapsed)) && leadInSettled());
      },
    };
    (window as unknown as Record<string, unknown>).__sentryDemo = handle;
    return () => {
      delete (window as unknown as Record<string, unknown>).__sentryDemo;
    };
  }, []);

  return null;
}
