import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { MeshBVH } from "three-mesh-bvh";
import { roomConfig } from "../../config/roomConfig";
import { getRoomMeshes } from "../../scene/viewportCamera";
import { useReplayStore } from "../../store/useReplayStore";
import { useViewStore } from "../../store/useViewStore";
import type { CameraId } from "../../types/security";
import { bakeSources } from "./avatarBake";
import { DOT_RISE, DOT_TALL } from "./AvatarLayer";

const CYAN = new THREE.Color("#35e0ff");
const CAMERA_ORDER: readonly CameraId[] = ["cam1", "cam2", "cam3", "cam4"];
/** Seconds for one unit of the floor spray's clock (`pointCloud.q`). */
export const SPRAY_PACE = 0.9;

/**
 * What the point cloud shows this frame, written by whoever plays it (plain mutable fields, read in the render
 * loop). `stance`: where the subject stands, the place the floor's spray is aimed at (its rays are cast when
 * this changes, also while `on` is false: the walkthrough sets it early, so that happens behind its loading
 * card). `p`: the progress of the dots that fly to his body (the dot-matrix build, counted on past 1); `q`: the
 * clock of the spray at the floor (0 as it sets off); `alpha` 0..1: how much of the landed cloud is there.
 */
export const pointCloud = { on: false, p: 0, q: -1, alpha: 0, stance: null as readonly number[] | null, subjectId: "" };

/**
 * The point cloud: a scan of the subject by the four cameras, as a LiDAR's point cloud is made. It is what
 * the walkthrough's dot-matrix build shows (Demo2Scene sets `pointCloud`) and what the viewer's POINT CLOUD
 * button plays (PointCloudScan sets it).
 *
 * Body dots (DOT_BODY of them, aKind 0): each sets off from one of the cameras at a moment of its own, flies
 * to a point on his body as it is posed now and goes out as it lands; the body's own dots come up there
 * (AvatarLayer's DOTS_FINISH).
 *
 * Spray dots (aKind 1): every camera also sprays the floor round him, in a disc about his feet. Its rays are
 * aimed at DOT_ROWS rings on the floor round his feet, out to DOT_REACH metres, each of DOT_COLS points: as
 * many on the smallest ring as on the widest, and the rings closer together towards the middle (DOT_GATHER),
 * so most of the dots land at his feet and they thin out evenly all round. Each lands on the first surface of
 * the room's scan it meets on its way there (castSpray: the floor, or the furniture standing near him), and
 * stays (each a little off its surface, towards the camera it came from): a round point cloud that is densest
 * about him, with his shadow in it. All four cameras are aimed the
 * same way, at the same disc (their rings and spokes lie between one another's). The dots of the inner rings
 * set off first, so the cloud spreads from his feet outwards. A ray that would hit him is left out (aKind
 * 2: the body dots are those), and so is one that meets nothing of the room or leaves it through the glass.
 * The spray's dots are tested against the scene's depth (uSpray 1: they alone), so he and the furniture cover
 * those that lie behind them; the body dots are drawn over everything (uSpray 0). The two have clocks of their
 * own (uP): the spray sets off once he is built.
 *
 * position: where a dot lands; aSrc: the camera it comes from; aSeed 0..1: when it sets off; uP: the build's
 * progress (counted on past 1); uTail: how much of the landed cloud is left.
 */
const DOT_BODY = 7000;
const DOT_ROWS = 134;
const DOT_COLS = 134;
const DOT_COUNT = DOT_BODY + CAMERA_ORDER.length * DOT_ROWS * DOT_COLS;
/** The spray's disc on the floor reaches this far from his feet (m). */
const DOT_REACH = 3.2;
/** How much its rings are drawn together towards his feet (1: evenly apart; 2: a ring's radius goes with the square of its number). */
const DOT_GATHER = 1.25;
/** Of the time the spray takes to set off, the share by which a dot's ring decides when (the rest is scatter). */
const DOT_SPREAD = 0.8;
/** A ray passing his axis nearer than this (m), below his head, is taken to hit him. */
const DOT_BODY_RADIUS = 0.3;
/** ...and he is taken to be this tall (m): he is bent over the chair while he is scanned. */
const DOT_BODY_HEIGHT = 1.6;
/**
 * A body dot's flight takes `flight` of the build's progress (it sets off a flight before the build's front
 * reaches its height). The spray at the floor has a clock of its own (SPRAY_PACE seconds a unit):
 * its dots set off over `sweep` of it and a flight takes `sprayFlight`, slow enough for the four streams to be
 * seen leaving the cameras and crossing the room.
 */
const DOT_TIMING = { flight: 0.24, sweep: 1.4, sprayFlight: 0.67 } as const;
const dotVertex = /* glsl */ `
  attribute vec3 aSrc;
  attribute float aSeed;
  attribute float aKind;
  uniform float uP;
  uniform float uSize;
  uniform float uTail;
  uniform float uSpray;
  uniform float uFloor;
  varying float vAlpha;
  void main() {
    float spray = step(0.5, aKind);
    // a body dot lands as the build's rising front reaches the height it is bound for (DOT_RISE)
    float lands = ${DOT_RISE.from.toFixed(2)} + ${DOT_RISE.climb.toFixed(2)} * clamp((position.y - uFloor) / ${DOT_TALL.toFixed(2)}, 0.0, 1.0) + ${DOT_RISE.scatter.toFixed(2)} * aSeed;
    float sets = mix(lands - ${DOT_TIMING.flight.toFixed(2)}, aSeed * ${DOT_TIMING.sweep.toFixed(2)}, spray);
    float u = clamp((uP - sets) / mix(${DOT_TIMING.flight.toFixed(2)}, ${DOT_TIMING.sprayFlight.toFixed(2)}, spray), 0.0, 1.0);
    // (slow off the lens, fast into him)
    vec3 p = mix(aSrc, position, u * u * (2.0 - u));
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = clamp(uSize * 3.0 / max(-mv.z, 0.3), 1.9, uSize * 2.5);
    // a body dot goes out as it lands; a spray dot stays where it has landed
    float landed = smoothstep(0.93, 1.0, u);
    vAlpha = smoothstep(0.0, 0.06, u) * mix(1.0 - landed, mix(1.0, uTail, landed), spray) * step(aKind, 1.5) * (1.0 - abs(spray - uSpray));
  }
`;
const dotFragment = /* glsl */ `
  uniform vec3 uColor;
  varying float vAlpha;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    if (d > 1.0 || vAlpha <= 0.0) discard;
    gl_FragColor = vec4(mix(uColor, vec3(1.0), 0.45 + 0.45 * (1.0 - d)), vAlpha * (1.0 - smoothstep(0.7, 1.0, d)));
  }
`;
const dotShared = { uColor: { value: CYAN }, uP: { value: 0 }, uSize: { value: 2.4 }, uTail: { value: 1 }, uFloor: { value: 0 } };
const dotUniforms = { ...dotShared, uSpray: { value: 0 } };
const sprayUniforms = { ...dotShared, uP: { value: 0 }, uSpray: { value: 1 } };
const sprayRay = new THREE.Ray();
const sprayLocal = new THREE.Ray();
const sprayHit = new THREE.Vector3();
/** A camera hangs on a wall or beside a pillar: what the scan has within this distance of its lens (m) is not a hit. */
const SPRAY_NEAR = 0.7;
/** Search structures of the room's scan, made once per geometry. */
const sprayTrees = new WeakMap<THREE.BufferGeometry, MeshBVH>();

/**
 * Works the spray out, once (some tens of thousands of rays against the room's scan: behind the loading card):
 * where each camera's rays land, given where he stands (`feet`). Fills the geometry's spray dots (from
 * DOT_BODY on) and the body dots' cameras. False while the room's scan is not there yet.
 */
function castSpray(geometry: THREE.BufferGeometry, cameras: readonly (readonly number[])[], feet: readonly number[]): boolean {
  const meshes = (getRoomMeshes() as THREE.Mesh[]).filter((m) => m.geometry?.getAttribute("position")?.count > 2);
  const box = useViewStore.getState().roomBounds;
  if (!meshes.length || !box) return false;
  const scan = meshes.map((mesh) => {
    let tree = sprayTrees.get(mesh.geometry);
    if (!tree) {
      tree = new MeshBVH(mesh.geometry);
      sprayTrees.set(mesh.geometry, tree);
    }
    mesh.updateWorldMatrix(true, false);
    return { tree, world: mesh.matrixWorld, inverse: mesh.matrixWorld.clone().invert() };
  });
  const target = geometry.getAttribute("position") as THREE.BufferAttribute;
  const src = geometry.getAttribute("aSrc") as THREE.BufferAttribute;
  const kind = geometry.getAttribute("aKind") as THREE.BufferAttribute;
  const at = target.array as Float32Array;
  for (let i = 0; i < DOT_BODY; i++) {
    const from = cameras[(i * 7) % cameras.length];
    src.setXYZ(i, from[0], from[1], from[2]);
    kind.setX(i, 0);
  }
  const [hx, hy, hz] = feet;
  const glass = roomConfig.windowWall.glassX;
  let i = DOT_BODY;
  cameras.forEach((o, c) => {
    sprayRay.origin.set(o[0], o[1], o[2]);
    for (let row = 0; row < DOT_ROWS; row++) {
      // (this camera's rings and spokes, a part of a step off the others'; every other ring half a step round)
      const radius = Math.pow((row + (c + 0.5) / cameras.length) / DOT_ROWS, DOT_GATHER) * DOT_REACH;
      const turn = (c / cameras.length + (row % 2) / 2) / DOT_COLS;
      for (let col = 0; col < DOT_COLS; col++, i++) {
        const angle = (col / DOT_COLS + turn) * Math.PI * 2;
        const fx = hx + Math.sin(angle) * radius;
        const fz = hz + Math.cos(angle) * radius;
        const d = sprayRay.direction.set(fx - o[0], hy - o[1], fz - o[2]).normalize();
        src.setXYZ(i, o[0], o[1], o[2]);
        kind.setX(i, 2);
        // does it pass his axis close by, below his head? then it hits him: left to the body dots
        const flat = d.x * d.x + d.z * d.z;
        const near = flat > 1e-6 ? ((hx - o[0]) * d.x + (hz - o[2]) * d.z) / flat : 0;
        const py = o[1] + d.y * near;
        if (near > 0 && Math.hypot(o[0] + d.x * near - hx, o[2] + d.z * near - hz) < DOT_BODY_RADIUS && py > hy && py < hy + DOT_BODY_HEIGHT) continue;
        // the first surface of the scan it meets
        let reach = Infinity;
        for (const { tree, world, inverse } of scan) {
          sprayLocal.copy(sprayRay).applyMatrix4(inverse);
          const hit = tree.raycastFirst(sprayLocal, THREE.DoubleSide);
          if (!hit) continue;
          const dist = sprayHit.copy(hit.point).applyMatrix4(world).distanceTo(sprayRay.origin);
          if (dist > SPRAY_NEAR && dist < reach) reach = dist;
        }
        if (!Number.isFinite(reach)) continue;
        reach -= 0.03;
        const x = o[0] + d.x * reach;
        const z = o[2] + d.z * reach;
        // (not what the scan caught beyond the glass, nor beyond the room's ends)
        if ((glass < 0 ? x < glass - 0.15 : x > glass + 0.15) || z < box.min[2] - 0.1 || z > box.max[2] + 0.1) continue;
        at[3 * i] = x;
        at[3 * i + 1] = o[1] + d.y * reach;
        at[3 * i + 2] = z;
        kind.setX(i, 1);
      }
    }
  });
  target.needsUpdate = true;
  src.needsUpdate = true;
  kind.needsUpdate = true;
  return true;
}

/** The cloud's dots: one geometry (body dots, then every camera's spray), drawn twice (see dotVertex's uSpray). */
function makeDots() {
  return {
    dotGeometry: (() => {
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(DOT_COUNT * 3), 3).setUsage(THREE.DynamicDrawUsage));
        g.setAttribute("aSrc", new THREE.BufferAttribute(new Float32Array(DOT_COUNT * 3), 3).setUsage(THREE.DynamicDrawUsage));
        g.setAttribute("aKind", new THREE.BufferAttribute(new Float32Array(DOT_COUNT), 1).setUsage(THREE.DynamicDrawUsage));
        // (a fixed scatter: the same dot sets off at the same moment every time the walkthrough is played or stepped)
        const seed = new Float32Array(DOT_COUNT);
        const scatter = (i: number) => Math.abs((Math.sin(i * 12.9898) * 43758.5453) % 1);
        for (let i = 0; i < DOT_BODY; i++) seed[i] = scatter(i);
        // the spray: from his feet outwards, ring after ring (see castSpray for a dot's ring)
        for (let i = DOT_BODY; i < DOT_COUNT; i++) {
          const ring = Math.floor(((i - DOT_BODY) % (DOT_ROWS * DOT_COLS)) / DOT_COLS);
          seed[i] = DOT_SPREAD * (ring / DOT_ROWS) + (1 - DOT_SPREAD) * scatter(i * 1.37 + 0.5);
        }
        g.setAttribute("aSeed", new THREE.BufferAttribute(seed, 1));
        return g;
      })(),
      dotMaterial: new THREE.ShaderMaterial({ vertexShader: dotVertex, fragmentShader: dotFragment, uniforms: dotUniforms, transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }),
      // (tested against the scene's depth: he and the furniture cover the dots that lie behind them, also once the room has its texture back)
      sprayMaterial: new THREE.ShaderMaterial({ vertexShader: dotVertex, fragmentShader: dotFragment, uniforms: sprayUniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }),
  };
}

/**
 * Draws the point cloud that `pointCloud` describes. Mounted once, in the scene; it costs nothing while the
 * cloud is off.
 */
export function PointCloudSpray() {
  const dots = useRef<THREE.Points>(null);
  const sprayed = useRef<THREE.Points>(null);
  /** The stance and cameras the rays were last cast for. */
  const cast = useRef("");
  const made = useMemo(makeDots, []);
  useEffect(
    () => () => {
      made.dotGeometry.dispose();
      made.dotMaterial.dispose();
      made.sprayMaterial.dispose();
    },
    [made],
  );

  useFrame(({ size }) => {
    const state = pointCloud;
    const replay = useReplayStore.getState();
    if (state.stance && useViewStore.getState().roomStatus === "loaded") {
      const cameras = CAMERA_ORDER.map((id) => replay.cameraPoses[id].position);
      const key = `${state.stance.map((v) => v.toFixed(2)).join()}|${cameras.map((c) => c.join()).join("|")}`;
      if (key !== cast.current && castSpray(made.dotGeometry, cameras, state.stance)) cast.current = key;
    }
    const ready = state.on && !!state.stance && cast.current !== "";
    const found = ready && state.subjectId ? Object.values(bakeSources.get(state.subjectId)?.models ?? {}).find((m) => m !== "failed" && m.root.visible) : undefined;
    const body = found && found !== "failed" ? found : null;
    if (sprayed.current) sprayed.current.visible = ready;
    if (dots.current) dots.current.visible = ready && !!body;
    if (!ready || !state.stance) return;
    if (body) {
      // the body dots are bound for his body as it is posed in this frame
      const target = made.dotGeometry.getAttribute("position") as THREE.BufferAttribute;
      body.surfacePoints((target.array as Float32Array).subarray(0, DOT_BODY * 3));
      target.needsUpdate = true;
    }
    dotShared.uP.value = state.p;
    sprayUniforms.uP.value = state.q;
    dotShared.uFloor.value = state.stance[1];
    dotShared.uTail.value = state.alpha;
    dotShared.uSize.value = 2.4 * (size.height / 720) * Math.min(window.devicePixelRatio || 1, 2);
  });

  return (
    <group raycast={() => null}>
      <points ref={dots} geometry={made.dotGeometry} material={made.dotMaterial} visible={false} frustumCulled={false} renderOrder={8} />
      <points ref={sprayed} geometry={made.dotGeometry} material={made.sprayMaterial} visible={false} frustumCulled={false} renderOrder={7} />
    </group>
  );
}
