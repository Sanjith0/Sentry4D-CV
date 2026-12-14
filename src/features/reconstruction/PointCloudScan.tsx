import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { subjects } from "../../config/subjects";
import { useReplayStore } from "../../store/useReplayStore";
import { useViewStore } from "../../store/useViewStore";
import { demoActive } from "../demo/useDemoStore";
import { subjectSample } from "../sentry/SceneActors";
import { pointCloud, SPRAY_PACE } from "./PointCloudSpray";
import { resetScanLook, scanLook } from "./scanLook";

/**
 * The viewer's POINT CLOUD view (the toolbar's button; it also puts the room in its wireframe): the scan the
 * walkthrough shows, played where the subject stands right now. From the moment it is switched on:
 *   - the four cameras spray the floor round him: the dots fly out of the cameras, land from his feet outwards
 *     on the floor and the furniture, and stay as a point cloud for as long as the view is on;
 *   - he turns to the X-ray look (over SCAN.xray seconds), and from SCAN.build[0] he is scanned back in from
 *     the floor up, small white dots gathering over the X-ray look until they close up into his body, done at
 *     SCAN.build[1]. That needs his body in the 3D + FOOTAGE look and him in the picture at this moment;
 *     without either, only the floor is scanned.
 * Switched off, the cloud fades over SCAN.out seconds. The walkthrough has the cloud to itself while it runs.
 */
const SCAN = { xray: 0.25, build: [0.6, 2.7], out: 0.35 } as const;

export function PointCloudScan() {
  const started = useRef<number | null>(null);
  const stopped = useRef<number | null>(null);
  const stance = useRef<number[] | null>(null);
  const subject = useRef("");

  useFrame(() => {
    if (demoActive()) {
      // (the walkthrough sets the cloud itself; this view starts over when it is back)
      if (started.current !== null) resetScanLook();
      started.current = stopped.current = null;
      return;
    }
    const view = useViewStore.getState();
    const now = performance.now() / 1000;
    if (!view.pointCloud) {
      if (started.current === null) return;
      // switched off: his body is itself again at once, the cloud fades
      resetScanLook();
      stopped.current ??= now;
      const left = 1 - (now - stopped.current) / SCAN.out;
      pointCloud.alpha = Math.max(left, 0);
      if (left <= 0) {
        pointCloud.on = false;
        pointCloud.stance = null;
        started.current = stopped.current = null;
      }
      return;
    }
    if (started.current === null || stopped.current !== null) {
      // switched on: aimed at where he stands now (the middle of the floor if he is not in the picture)
      started.current = now;
      stopped.current = null;
      const id = subjects[0]?.id ?? "";
      const here = id ? subjectSample(id, useReplayStore.getState().currentTime) : null;
      subject.current = here && view.subjectRenderMode === "hybrid" ? id : "";
      stance.current = here ? [here.position[0], here.position[1], here.position[2]] : [0, view.roomBounds?.min[1] ?? 0, 0];
    }
    const s = now - started.current;
    pointCloud.on = true;
    pointCloud.stance = stance.current;
    pointCloud.subjectId = subject.current;
    pointCloud.alpha = 1;
    pointCloud.q = s / SPRAY_PACE;
    pointCloud.p = (s - SCAN.build[0]) / (SCAN.build[1] - SCAN.build[0]);
    if (!subject.current || s >= SCAN.build[1]) return resetScanLook();
    const floor = stance.current?.[1] ?? 0;
    const up = THREE.MathUtils.smoothstep(s, 0, SCAN.xray);
    scanLook.hologram = up;
    scanLook.holoBand = floor + THREE.MathUtils.lerp(-0.25, 2.1, Math.min(s / SCAN.build[0], 1));
    if (s < SCAN.build[0]) {
      scanLook.hideBody = s >= SCAN.xray;
      scanLook.dots = -1;
    } else {
      scanLook.hideBody = false;
      scanLook.dots = pointCloud.p;
    }
  });
  return null;
}
