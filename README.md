# Sentry3D (Sentry4D-CV)

Interactive 3D security investigation console: a LiDAR-scanned room, a video-game-style free camera, four virtual CCTV cameras, and one master replay timeline that drives the recordings and the 3D scene together.

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # typecheck + production build
```

## Assets

| Path | What | If missing |
|---|---|---|
| `public/assets/room.glb` | Polycam LiDAR scan (textured, meters, Y-up) | Procedural placeholder room |
| `public/videos/Jason_cam_01.mov`, `Jason_Cam_02.MOV`, `Jason_cam_03.mov`, `Jason_Cam_04.mov` | Real CCTV recordings (paths in `config/cameras.ts`; **case-sensitive** on Linux hosts) | Feed shows FILE NOT FOUND / CODEC NOT SUPPORTED (never substituted) |

### Getting a sharper scan

The app applies max anisotropic filtering, sharpening, ambient occlusion and grading. Tune these in `roomConfig.rendering`, or use the PERF / BAL / ULTRA toggle in the toolbar. The **blobby geometry**, though, comes from the export and can only be fixed at the source. In Polycam, re-export the GLB at the **highest mesh detail** (Full/raw, not Optimized) and the largest texture size, then replace `public/assets/room.glb`. No code changes are needed. The console logs the interior size; it should still read ≈ 4.80 × 3.13 × 13.55 m. If the new export uses a different origin, update `roomConfig.interior` and the camera poses. Files over 100 MB can't be pushed to GitHub: share them separately, or compress with `npx @gltf-transform/cli meshopt in.glb out.glb` (drei loads meshopt automatically).

Three of the recordings are iPhone HEVC (Main 10, HDR). They play in Chrome or Safari on macOS but **not in Firefox**; the feed shows "CODEC NOT SUPPORTED" there. For other browsers, transcode to H.264 MP4s with a keyframe every ~1 s (`-g 30`) and `-movflags +faststart` for smooth scrubbing.

## Configuration (all in `src/config/`)

- **`roomConfig.ts`**: GLB transform (scale/rotation/offset), `interior` = the real room box in scan coordinates (the scan also contains stuff seen through the window wall; grounding, framing and the ceiling cut use this box, so the floor is y=0 and the room center is the origin), material mode (`unlit` shows the scan as captured; `standard` = lit PBR), lighting, ceiling cut height, supplemental floor/wall patches for scan holes, placeholder dimensions. The GLB file is never modified; materials are cloned in memory.
- **`cameras.ts`**: names and video files of the four cameras.
- **`camera-poses.json`**: each virtual camera's calibrated pose: `position` (m), `yaw`/`pitch`/`roll` (degrees; yaw 0 = looking toward −Z, + = turn left; + pitch = look up), `fov` (vertical FOV of the 16:9 frame). **Edit it from the app** (see Calibrating cameras below), not by hand.
  - `offset`: sync offset, **`videoTime = masterTime + offset`**. Defaults come from `src/config/camera-sync.json`.

## Calibrating cameras (in the app)

1. Select a camera (marker click, **1–4**, or the CCTV feed's 👁), then click **CALIBRATE CAMERA**.
2. The real recording is overlaid on the virtual view inside the 16:9 frame. Set the overlay **opacity**, or use **DIFFERENCE** blend: matching areas go dark, so align until the image is darkest.
3. Adjust until the room lines up with the footage:
   - **Drag** in the view to aim (the image follows the cursor), **wheel** = FOV.
   - **W/A/S/D** move, **Q/E** down/up, **←/→** pan, **↑/↓** tilt, **[ / ]** FOV, **, / .** roll. Hold **Shift** for fine steps (1 cm / 0.1°).
   - Or use the sliders and number fields (X/Y/Z, pan/tilt/roll, FOV).
   - Tip: scrub to a frame with no people in it, then match fixed features (wall edges, the TV, booths). Get FOV and position roughly right first, then refine aim.
4. **SAVE TO PROJECT** writes all four poses to `src/config/camera-poses.json`, without reloading the page. Commit that file to share the calibration. **REVERT CAM** undoes unsaved edits; a • marks cameras with unsaved changes.

Saving goes through a small dev-server endpoint (`vite.config.ts`, `sentry3dConfigWriter`), so it only works under `npm run dev`. It accepts only the two whitelisted, validated JSON files. In a production build, use **COPY JSON** instead.

## Annotating real subjects (video → 3D floor)

**ANNOTATE SUBJECT** (header) pauses playback, opens the annotation panel beside the 3D view, and switches the 3D view to TOP.
1. Pick a camera tab (or press **1–4**), step to a frame (**←/→** = ±1 frame, **Shift** = ±0.5 s, or the buttons), and click the person's **feet**.
2. The point is projected onto the floor (y = 0) with the calibrated camera and appears in the 3D room as a cyan pillar, with a sight ray from the camera and a label (camera, master/video time, X/Y/Z, confidence).
3. Verification:
   - In the frame, the **cyan dot** is your click and the **dashed ring** is the 3D point projected back into that camera.
   - An **amber ◆** shows another camera's annotation at the same time, projected into this view. If calibration and sync are right, it sits on the same person's feet.
   - The confidence comes from the expected floor error for a 6 px click error. You get warnings near walls and at grazing angles, and when the ray hits scanned furniture or walls before reaching the floor.
4. Correct: click ✎ on a row, then re-click in the video, or click the floor in the TOP view (`source: "manual-topdown"`). Delete with 🗑. **Undo** with the button or **Cmd/Ctrl+Z**.
5. Annotations auto-save in this browser. **EXPORT JSON** downloads the active person (`{personId, observations:[{masterTime, cameraId, pixel, worldPosition, source}]}`). **IMPORT** accepts that format or `{datasets:[…]}`. **SAVE TO PROJECT** writes all persons to `src/data/person-annotations.json` (dev server); commit it. That file also seeds a browser that has no saved annotations. **RE-PROJECT** recomputes positions from the clicked pixels after a calibration change.

Times are **master time** (`masterTime = videoTime − offset`). Pixels are normalized `[u, v]` in the upright displayed frame (0,0 = top-left). The math lives in `src/lib/videoProjection.ts` (`videoPixelToWorld`, `worldToVideoPixel`).

## Tracked subjects in 3D (Phase 2)

`src/features/sentry/SceneActors.tsx` renders each subject in `src/config/subjects.ts` (default: `SUBJECT 01` ← annotation dataset `person_01`) as a volumetric humanoid in the room. It's driven only by the master clock, so play, pause, seek and speed changes are deterministic, and the subject occupies the same spot in every camera mode.

Trajectory (`src/features/sentry/trajectory.ts`, tunables in `trajectoryConfig`):
- Observations within `clusterWindow` (0.2 s) count as simultaneous and are **fused**: a manual top-down correction beats a video click, which beats future automatic detections. Same-priority disagreements are resolved by the surrounding track, and the rest are combined by a weighted mean (σ comes from each camera's projection geometry). Source camera IDs are kept.
- **Outliers** are rejected, with a stated reason, when a sample lies far off the path between its neighbours and reaching it would need more than `maxSpeed` (3 m/s). See the verdicts via `buildTrajectory(...).verdicts`.
- A cubic Hermite curve passes exactly through the fused samples; segments longer than `gapSeconds` are straight lines marked **ESTIMATED** (amber outline and label, plus an incident-log event).
- The subject is hidden before the first and after the last observation. Facing comes from movement, and the walk cycle comes from distance travelled.

Store: the header subject count, entry/gap/exit events (from real annotations only), live selection details (click the subject), and **X**-ray shows the subject through walls.
CCTV view → **TRACKING DIAGNOSTICS** ghosts the real recording and marks the annotated feet (orange) and the projected 3D subject (cyan) with their pixel error.

## Cross-camera evidence & X-ray (Phase 3)

**Evidence ≠ recording ≠ field of view.** A camera only counts as seeing a person when there is real evidence:
- Every feet click in the annotation panel is implicit **observed** evidence for that camera at that master time.
- Explicit **visibility marks**: in ANNOTATE SUBJECT, the "CAM 0X sees person?" row has OBSERVED / OCCLUDED / OUT OF FRAME / UNKNOWN for the current camera and frame. A mark holds until the next evidence in that camera. Marks are stored in `src/data/person-annotations.json` (`visibility: [...]`) alongside the observations.

Per camera at master time *t* (`src/features/sentry/evidence.ts`, tunables `evidenceHold` 0.5 s / `evidenceBridge` 2 s in `config/subjects.ts`):

| State | Meaning |
|---|---|
| TRACKING | within ±0.5 s of an observation in this camera, or between two of them ≤ 2 s apart |
| OCCLUDED / OUT OF FRAME / UNKNOWN | explicit mark (holds until the next evidence) |
| NO DETECTION | seen earlier in this camera, no current evidence |
| NO EVIDENCE / NOT RECORDING | never observed here / no footage at *t* |

Person status: **OBSERVED** (≥ 1 camera tracking, listed by name) → otherwise **ESTIMATED** (with last-seen camera and time) or **LAST SEEN** after the final observation. An unobserved position is never shown as confirmed. The body and label turn amber when not observed.

Where it shows: the **Camera evidence** panel (bottom-right of the 3D view; click a camera to view through it; **LOCATE** points the free camera at the person); camera markers and CCTV feed badges (◉ TRACKING pulses); dashed sight lines from tracking cameras to the person; the trail is cyan where observed and amber where estimated.

**X-ray** (header toggle or **X**): each body part gets a fresnel glow shell parented to the animated limbs. It is drawn with `depthFunc: GreaterDepth`, so it appears only where scanned geometry hides the body. Scene depth testing is otherwise unchanged. Sight lines are drawn through walls while X-ray is on.

Demo moment (verified in the real footage): **25.35 s**. CAM 01 is out of frame (person beside or below its mount), CAM 02 is tracking, so PERSON 01 is OBSERVED. Free-camera spot where they stand behind the bin and table: LOCATE, or `focusFreeCamera([1.2, 0.9, -2.2], [-0.94, 0.95, -6.06])` from dev tools.

## The subject in 3D (reconstructed body with the footage on it)

The **Camera evidence** panel has a **SUBJECT** selector:
- **3D + FOOTAGE** (default): the reconstructed 3D body carrying the real camera pixels of the shown instant. From a camera's own angle the subject is that camera's footage; in between, and on the sides no camera sees, it is the 3D model.
- **3D MODEL:** the same body with only its baked texture (one texture fused over the whole clip).
- **CUT-OUT:** one camera's actual segmented pixels, as a flat cut-out.
- **DEBUG:** the generic avatar (also what is shown when a clip has no reconstruction).

### 3D + FOOTAGE (`src/features/reconstruction/hybridProjection.ts`, `AvatarLayer.tsx`)

The 3D MODEL is complete from every side but soft: its texture is one average over 21 seconds of a person who is about 300 px tall in the footage. The CUT-OUT is as sharp as the footage but flat. This look combines them the way image-based rendering does (view-dependent projective texturing):

- **Surface:** the reconstructed body in the pose of the shown frame, plus the chair he picks up and carries (below).
- **Colour:** every point of the surface is projected into the four camera frames of that instant, with the calibration the body was fitted with. Where a camera really sees the point (inside its cut-out, not hidden behind another part of the body in a depth map rendered from that camera, not at a grazing angle) its pixel is used. Cameras are weighted by how close they are to your viewing direction, so the camera you look along wins and the hand-over between two cameras is continuous while you orbit. Of two cameras far from your viewing direction the nearer one counts more, so the view between two cameras is not a double exposure of both. Away from a camera only what it saw within about 30° of square on is used in full, and nothing it saw at more than 53°: a slanted surface lies within a few pixels of an outline, where the pixel may as well be the wall or the chair beside it. At a camera, its cut-out lies over that blend as it is, as a layer of its own that is complete within 4.5° and gone at 11°.
- **Fill:** points no camera sees at that instant keep the baked texture of the 3D MODEL.
- **Tone:** a camera films a part of the body lighter or darker than that texture holds it (the back of the hoodie under the ceiling lights while he bends over the table). `tone.py` measures the difference per cut-out and body part (18 parts). Away from a camera, the viewer uses it to decide which footage pixels belong on the body (brightness and hue against the texture in that camera's tone, stricter along the rim of the cut-out, where the wall behind him tints the pixels), and it gives the fill the tone of the footage beside it, so the parts no camera shows do not stand out as dark patches and the pixels of two cameras meet in one tone. At a camera, its pixels are the recorded ones, unchanged.
- **Outline:** within 5° of a camera the silhouette is the footage's own. Slivers of the body outside that camera's cut-out are trimmed, and cut-out pixels the mesh does not cover (hair, loose cloth, fingers) are drawn on a card that follows the depth of the body. Both fade out by 12°, where the outline of the mesh takes over. A part the cut-out lacks because furniture stood in front of it (shins behind a table) is not trimmed: it is drawn from the other cameras or the 3D MODEL, so the body has no hole there when you stand closer than the furniture. Along such a part the rim of the cut-out is part furniture (the sofa's orange across a knee): `rims.py` replaces its colours with the person's own from a few pixels further in, the last 4 px are not projected, and the card stops short of it, so the body carries neither a line of the sofa nor a ledge where the cut-out ends.
- **Registration:** where a camera's calibration is weakest (the person one or two metres from the wide-angle lens of CAM 01, or entering a frame at its edge) the fitted body and that camera's cut-out are more than 100 px apart in the worst frames, and footage would land on the wrong part of the body. `register.py` measures, per cut-out, the scale and shift that put it back on the body (needed for 128 of the 1077 cut-outs of clip02). 17 cut-outs that show only a sliver of the person or still disagree with the body are not projected; the body shows the other cameras and its baked texture there.
- **The same frame, always:** pose and pixels both come from the master time, so pausing, scrubbing or stepping shows exactly what playing shows. While the cut-outs of a frame are still downloading, the last complete frame (at most 3 frames back) stays on screen.
- **Labelled as what it is:** **OBSERVED VIEW** within 6° of a camera, otherwise **3D BODY + FOOTAGE**, with the number of cameras that contribute real pixels at that instant and the nearest camera's angle from your view. The LiDAR room occludes the subject; **X-ray** works as before.

**The chair.** From 15 s he holds a chair, at 18.9 s he lifts it and from 19.8 s he carries it out; a body model alone shows empty hands. `chair.py` reconstructs the chair as a rigid object: a proxy of the café chair (seat, slatted backrest, four legs, with dimensions fitted to the views in which it stands alone) and one position and orientation per frame (standing, pulled, lifted, carried in both hands). The viewer draws it like the body, piece by piece (seat, backrest, each leg in six segments): real pixels for every piece a camera's cut-out shows, the grey proxy for the pieces it lacks (`register.py` decides that per cut-out), so the chair has its seat and four legs from every side in both 3D looks. The proxy's two greys are measured from the footage (panels and legs separately), and away from a camera a leg, which is a few pixels wide, only takes footage pixels that look like a leg and not the trousers behind it. The chair is silver metal with a slight gloss, so the proxy is not shaded as one flat grey: its slats have rounded edges (a normal map), its legs are lit as round tubes, and its colour follows what the metal would mirror in this room (floor, lit ceiling, daylight from the glass wall, the ceiling lights). That applies to the proxy's own colour only; footage pixels on the chair stay as recorded. With **WIRE** on, the chair is a wireframe like the room (a line mesh of its own in the GLB, drawn a little stronger than the room's lines so it can be told apart from the furniture behind it), and the person stays solid without the chair's pixels on him. The laptop he puts on the seat is not modelled.

Limits (with frames and angles in `experiments/reconstruction/avatar/README.md`, "Limits and upgrade paths"):

- The head is 30 to 40 px wide in the footage, so that is the sharpness of the face from a camera's angle. From about 6° off a camera the face is softer: where the camera saw the head at a slant (under the jaw, the far cheek) the 3D MODEL's blurred face shows, for example as a dark arc under the chin.
- The lower body leaves the frame of CAM 01 and CAM 04 when he is close to them. What is outside a frame or behind furniture is the 3D model or another camera, with a visible step in sharpness and width where it meets the footage (usually at knee or thigh height).
- Between two cameras the hand-over shows: their pixels meet in one tone, but not in one sharpness (a seam down his back at 14.2 s, 20° to 30° from CAM 01). Between 5° and 12° from a camera, slivers of the body outside its cut-out are half transparent.
- A cut-out that contains something else puts it on the body next to that camera (the bottles on the table in front of his legs at 8.2 s, a leaf of the plant at 17.5 s, both next to CAM 02).
- The chair's pose is approximate while it is carried (2 to 3 cm, about 8°). Its thin legs are partly missing from the cut-outs. Where a cut-out lacks a leg it is the grey proxy, which can stand a little apart from the seat and can change between footage and proxy from one frame to the next. That also happens at a camera's own position: from CAM 01 the two legs on the right of the picture are separate grey bars below the seat from 20.4 s to 21.0 s and the long leg on the left ends half-way at 23.0 s, while from 21.1 s to 22.9 s the chair there follows the recording closely.

### 3D MODEL (`src/features/reconstruction/AvatarLayer.tsx`)

The person used to be drawn as the cut-out pushed forward by a height map of its own silhouette: exact from the source camera, an inflated blob from anywhere else, and a different blob every time the source camera switched. The 3D MODEL replaced that with a real reconstruction, and it is the surface the 3D + FOOTAGE look paints on:

- **One body for the whole clip.** A parametric human body is fitted to the 2D keypoints and SAM 2 silhouettes of all four cameras over all frames: one shape, one clothing layer, one texture, and per frame only the root and the joint angles. It is a normal skinned GLB with a baked animation in room coordinates (`public/reconstruction/<clip>/avatar/subject-01.glb` + `avatar.json`).
- **The same pose at the same time, always.** The pose is set from the master time (`mixer.setTime(masterTime − t0)`), so pausing, scrubbing or stepping backwards shows exactly what playing does. Nothing switches with the viewing angle.
- **Texture is footage.** Every texel is the robust consensus of the camera pixels that saw it over the clip; surface that no camera saw (20 % on clip02) is filled from neighbouring / mirrored texture. The cameras are brought to a common colour with one offset per camera and channel, so dark clothing is the same neutral dark whichever camera a texel came from.
- **It drives the track.** Where the body exists, the subject's floor position, heading, ring and trail follow it instead of the sparse manual annotations (`refineTrajectory` in `useSubjectTracks.ts`); presence and camera evidence still come from the annotations.
- **Labelled as what it is:** the panel shows **RECONSTRUCTED 3D BODY** with the number of cameras the pose is fitted from at that instant (cameras with a usable detection of the body, which can be fewer than the cameras marked as tracking), and says so when there is none and the pose is carried from neighbouring frames.

How it is built, what is measured against the footage and what is inferred: `experiments/reconstruction/avatar/README.md`. Measured on clip02 (315 frames, 1077 camera views): median keypoint error 2.4 to 4.1 px (1.4 to 2.4 cm on the subject) per camera, silhouette IoU 0.79 to 0.88, planted feet move 0.3 mm per frame, no joint beyond its limits. Limits: the face is a blurred average in this look; fingers and cloth wrinkles are not resolved.

```bash
cd experiments/reconstruction/avatar      # after the CUT-OUT steps below; CPU only, about 23 min for clip02 (+ 7 min for the chair)
PY=../.venv-avatar/bin/python             # venv and the two ONNX models: see avatar/README.md
export AVATAR_MODELS=../models
for s in pose2d calibrate fit shape refine shape texture chair register rims tone export validate export; do $PY $s.py --clip clip02 || break; done
```

### CUT-OUT (segmented footage in 3D)

How CUT-OUT works (`src/features/reconstruction/AppearanceLayer.tsx`):
- Per master-time frame, the crop is placed on a vertical plane at the tracked position, facing its **source camera**, and projectively textured from that camera.
  - Seen from the source camera it reproduces the footage exactly, except for the rim of a cut-out along furniture that hides the rest of the body: the avatar pipeline (`avatar/rims.py`) repaints it with the person's own colour, a few hundred pixels in about half of the cut-outs of clip02.
  - From elsewhere it is a flat cut-out at the person's real location.
  - Nothing is invented for unseen sides.
- **SOURCE:** AUTO picks the camera closest to your viewing direction, with hysteresis; C1–C4 force one.
- **Labels:** **OBSERVED VIEW** (≤3° from the source camera) or **RECONSTRUCTED PERSPECTIVE** (with the angle); above 45° a low-support warning is shown.
- The LiDAR room occludes the cut-out. **X-ray** shows the real silhouette in cyan wherever geometry hides it.
- Outside processed clips, the debug avatar is shown automatically.
- A usable segmentation in a camera counts as observed evidence for that camera.

`public/reconstruction/` is git-ignored because it is derived footage of a real person; the cut-outs and the reconstructed body of the demo clips were added explicitly (`git add -f`) so that the hosted demo can show them. To regenerate the cut-outs, from `experiments/reconstruction/`:

```bash
python3.12 -m venv .venv && .venv/bin/pip install -r requirements.lock.txt   # Homebrew Python 3.12 (needs lzma)
curl -L -o checkpoints/sam2.1_hiera_small.pt https://dl.fbaipublicfiles.com/segment_anything_2/092824/sam2.1_hiera_small.pt
.venv/bin/python preprocess/extract_clip.py --clip clip01 --t0 8.6 --t1 10.4 --fps 15 --cams cam1,cam2
# data/clip01/track.json: tracked boxes per frame (exported from the app's trajectory; see segmentation/segment_sam2.py)
.venv/bin/python segmentation/segment_sam2.py --clip clip01 --cams cam1,cam2 --test   # check 3 frames first
.venv/bin/python segmentation/segment_sam2.py --clip clip01 --cams cam1,cam2
.venv/bin/python segmentation/background_plate.py --cams cam1,cam2
.venv/bin/python segmentation/export_sprites.py --clip clip01 --cams cam1,cam2      # -> public/reconstruction/clip01/
```

Review `data/<clip>/review_<cam>.jpg`. To override a bad mask, put a PNG in `data/<clip>/masks_manual/<cam>/<k>.png`.

## Camera sync

Current offsets were measured from audio, using three claps heard by all four cameras plus GCC-PHAT (see `experiments/reconstruction/REPORT.md`). The earlier manual values are kept in `experiments/reconstruction/calibration/camera-sync.manual-original.json`, and annotations were re-timed to keep their video frames.

Open with the **SYNC** button in the CCTV panel header (or press **Y**).
1. Scrub or frame-step the master time to a sharp moment that every camera sees (a clap, a door closing, an object set down).
2. Type each camera's offset, or nudge it (±1 s / ±0.1 s / ±1 frame), until all four previews show the same instant. Changes apply immediately.
3. Offsets auto-save to this browser. **SAVE TO PROJECT** writes them to `src/config/camera-sync.json` (dev server); commit it so the whole team shares them. **COPY JSON** / **RESET** (revert to the file) are also available.

Clips that haven't started at the current master time show "NOT RECORDING YET" (parked on frame 0); clips past their end show "RECORDING ENDED". The timeline's thin lanes show each camera's covered range.
- **`incident.ts`**: incident name, recording start time (wall-clock display), event type → color mapping.

## Controls

| | |
|---|---|
| Free cam | click scene = mouse look (pointer lock), **WASD** move, **Space/E** up, **Shift/Q** down, **Ctrl** sprint, wheel = speed, **Esc** release |
| Modes | **F** free · **O** orbit · **T** top-down · **1–4** view through CCTV camera · **R** reset view |
| Replay | **K** (or Space outside free cam) play/pause · **←/→** ±5 s (Shift ±1 s) |
| Calibrate (CCTV view) | drag = aim · wheel = FOV · **WASD** move · **Q/E** down/up · arrows pan/tilt · **[ ]** FOV · **, .** roll · **Shift** fine |
| Toggles | **X** X-ray · **M** Sentry Mode · **C** coverage frustums · **H** ceiling · **Y** camera sync · **Esc** close overlay |

Click a camera marker in the 3D view to look through it (its feed highlights). Click a feed to enlarge it over the viewport (it is also linked to its 3D marker), and use 👁 to view through that camera.

## Demo mode

**DEMO MODE** in the header (or opening the app with `?demo` in the address, e.g. `/?demo`) plays a 25-second automatic walkthrough of the viewer and then puts everything back the way it was (time, play state, camera, view options):

| At | What it shows |
|---|---|
| 0.0 s | the four CCTV recordings side by side, already playing; the subject picked out in each one (SAM 2.1 mask) |
| 2.0 s | SUBJECT LOCKED: push into CAM 02, then the 3D view flies through the room to CAM 03, 04 and 01 (every camera once, three flights; that leaves more of the 25 s for the replay), the way the camera buttons move it; each camera's recording is up for a beat (dissolving out as it leaves, back in on arrival) and the flights keep moving; the 3D view carries the recordings' exposure for the whole pass (so the dissolves don't brighten) plus their grain (X-ray tint, recordings at 2.5×) |
| 5.32 s | REAL FOOTAGE 100% → 0% on CAM 01: the 3D reconstruction under the same camera, same instant |
| 6.92 s | LIDAR DIGITAL TWIN: the room melts to its wireframe (1.4 s) while the subject keeps walking (easing into 0.55x slow motion) |
| 8.32 s | the subject fades out as a hologram mid-stride; the camera swings out while time rewinds and the wireframe room thins away under a descending scan grid |
| 9.77 s | the bare floor grid and the four cameras' coverage; the room is rebuilt from the scan, and at 10.62 s the replay starts (1.5x): the subject walks in while his whole path is drawn on the floor, the part he has walked in cyan and the part still ahead of him in red; his way in and his way back are two lines, each where the tracker put it, and the path clears under his feet |
| 11.62 s | straight above the room as he walks (entry, dwell and exit labels, metres walked so far) |
| 13.12 s | the replay carries on (1.5x while he walks, up to 2.4x only while he stands at the table) while the camera orbits the whole room and comes down to the subject (the scanned frames of the window wall dissolve, so the room stays open to the camera as it passes outside) |
| 19.1 s | wireframe room, the subject alone with the tracking readout; the camera closes in and holds near the CCTV cameras' lines of sight (where he is shown from real footage), hurrying across the angles between them |
| 21.8 s | slow motion (0.4×): a free camera circles the subject and walks with him as he carries the chair on: real footage / X-ray / full 3D, with the room re-textured under the full 3D; it comes to rest in front of him, on CAM 01's line of sight (so his face is his own recorded pixels, not a blend of two cameras), as he walks towards the camera |
| 23.8 s | end card over that front view, with a slow push in (stays 5 s, then the demo closes itself) |

**Esc** leaves at any time (on a touch screen: tap, then EXIT DEMO). For a clean screen recording put the browser in full screen first. The walkthrough is built for a landscape window; an upright phone gets a simplified stacked layout.

### Demo 2

**DEMO 2** in the header (or `/?demo=2`) is a second 25-second cut made for a short post, for someone who has never seen the product. It has no title card: it starts on the four recordings, and every beat is something the system does with them. Each beat has one caption of two short lines in plain words; read one after the other, the captions say what the product does. Next to nothing else is written on the picture itself: the brand and the incident's clock at the top, the title bar over the recordings at the start, a label on either side of the wipe, one on the recording beside the tracking shot, the time to the exit, the times of the timeline. Round the picture, outside the captions' column, an analysis console shows the reconstruction's own figures (see The console, below). Captions are sized to stay inside a 4:5 crop of a 16:9 recording (the last shot, the timeline, uses the full width):

| At | Caption | What it shows |
|---|---|---|
| 0.0 s | Four security cameras. One room. | the four recordings, already playing when the loading card goes (he turns from the table to the chair); over them a title bar whose reel of analysis names spins like a slot machine's (fast and smeared at first, braking all the way) and stops on "Incident reconstruction" at 1.3 s with a short swing and a glow. The bar is only the middle of the reel: the names on their way in and out show above and below it, fading to nothing towards the top and the bottom, and leave once it has stopped (gone by 1.7 s). The bar then moves under the recordings and a sweep crosses every feed. Until the sweep the feeds show footage from 2.65 s before the clock's own time (0:13.95 on), and the sweep brings them up to it: right of its line a feed still plays that earlier footage, left of it the recording at the clock's time (0:18.1 on). Both play all the while, so no feed stops or starts again, and the clock in the top bar runs from 0:15.45 to 0:18.7 while the line crosses (5.4x) |
| 2.1 s | One person. Found in every camera. | his SAM 2.1 cut-out lights up feed by feed; the bar's spinner turns into a check mark |
| 3.4 s | The same moment. Rebuilt in 3D. | push into CAM 01 and on into its picture, until he is large in it: 1.5 times closer by 4.2 s, creeping on to 1.56 times, onto the lower part of the picture with him on the right. A wipe crosses the picture, the recording on one side ("REAL FOOTAGE") and the 3D view of the same instant on the other ("3D RECONSTRUCTION"); both show the same part of that camera's view at every moment, so they stay in register while the picture moves. The wipe takes 1.6 s at an even pace. Behind its line the room's wireframe shows over the 3D view, in a band that trails the line over up to 40% of the picture's width: at full strength next to the line, fading out towards the band's far end. Under those lines the room keeps its texture and its colours but is darker (half of its light next to the line, all of it back towards the band's far end), so that the lines show on a bright floor or wall too. He and the chair he carries keep their own look. As the line reaches the right edge the band closes up on it and is gone before the next shot |
| 5.7 s | The whole room. Scanned to scale. | the view rises out of CAM 01 to the whole room from outside, giving back that camera's whole view over the first 0.45 s (ceiling off, only the room itself: what the scan caught beyond its walls is left out), the room melts to its LiDAR wireframe, the four cameras' coverage unfolds under their names, the room's three sizes are drawn on it as dimension lines (see The dimension lines, below), time rewinds |
| 8.1 s | Every step. Tracked across cameras. | the replay from his entry (1.6x; he starts walking at 7.5 s, under the whole-room view) in one shot that goes once round him: it dives from the whole-room view to where CAM 01 hangs, then flies from one camera's line of sight to the next (CAM 01 behind him, CAM 02, high over his far side, CAM 03 in front of him, CAM 04), slowing on each line and never stopping. On a camera's line his body is that camera's own recorded picture of him, so most of the shot shows him as a camera saw him. A thin sight line from every camera that sees him at that moment, his path growing behind him, the forecast arrow ahead. Beside it (landscape only) the recording of the camera whose line the shot is on plays in step under "REAL FOOTAGE · CAM 0x", zoomed on him, and its frame lights up when the next camera takes over (CAM 01, CAM 02, CAM 03). From 12.75 s he is at the table and the shot moves in on CAM 04's line; the replay goes on at the same pace |
| 13.95 s | Any angle. Any moment. | the same shot and the same replay, with no cut and no change of look as the caption comes: a free camera from CAM 04's line of sight round to CAM 01's as he steps from the table to the chair, bends to it, lifts it and turns: 3D + footage (1.2 s, as in the tracking shot), X-ray in the wireframe room (2.1 s), 3D + footage (1.1 s; front-on at the end, his own recorded pixels). The pace stays at 1.6x until 16.24 s and then eases down to half speed, which it reaches at 18.35 s: he lifts the chair while the pace comes down. From his entry to the end of the walkthrough the replay leaves out no moment of the recording and never runs faster than 1.6x |
| 18.35 s | Subject's next move. Predicted. | he walks off; the camera swings out over the window wall to a view that holds him and the door and closes in as he nears it: the forecast arrow, the dashed route to the exit and, on the exit, the time to it |
| 21.2 s | The whole incident. In one view. | the room turns to its wireframe and the camera comes round beside the track. His reconstructed body at five earlier moments (0:04.9, 0:06.5, 0:10.3, 0:19.0, 0:21.1) stands along the path, each under its time, while he himself walks on among them in white under "NOW" |
| 23.8 s | Security footage in. 3D replay out. | end card: the name, the two lines, the address and, small, "Reconstructed from real CCTV footage, not AI-generated content" ("CCTV" in the same light blue as "3D replay out.") |

**The console.** Round the picture Demo 2 carries the panels of an analysis tool (`Demo2Console.tsx`), in a mono face, small capitals and square corners. They are there for the look of an instrument and for anyone who stops the video to read them; the captions tell the story without them. All of it sits outside the column the captions keep to, so a 4:5 crop of a 16:9 recording leaves the panels out.

| Where | What it shows |
|---|---|
| beside the brand | the stage of the pipeline the picture is at (FOOTAGE, DETECT, RECONSTRUCT, TRACK, FREE VIEW, FORECAST, TIMELINE) with a pip per stage, and the incident's number |
| beside the clock | what the picture is made of: for the recordings their number, frame size and length (4 CAM, 1920x1080, 40.0 S); from the 3D view on, the scan's triangle count and the room's size in metres, length by width by height (392K TRI, 13.6 x 4.8 x 3.0 M; the figures the dimension lines put on the room) |
| bottom left, CAMERAS | per camera: a lamp that is lit while that camera's recording has his cut-out about the shown moment (in most of the 0.6 s either side of it), the distance from the camera to his chest (metres, as a figure and as a bar of half-metre segments), and the offset its recording is synchronised with |
| bottom right, PERSON 01 | whether he is tracked or estimated at the shown moment, which cameras have him, his speed, his heading (0 degrees = the room's north end), the metres he has walked, and the room from above on a one-metre grid: the four cameras and their horizontal fields of view, the line he has walked, the cameras' lines of sight to him, the forecast, the timeline's moments, and where the viewport looks from |
| along the bottom edge, CAM COVERAGE | the incident's 40 s as ticks of 0.2 s, each as high as the number of cameras that have him then (by the same measure); bright up to the shown moment, which a white line marks |

The two panels need a landscape window with room beside the captions' column (about 3:2 or wider); a narrower landscape window gets the top line and the strip, an upright one the strip alone. During the push into CAM 01's picture and the wipe the panels are away (the picture is the comparison there), and beside the tracking shot the recording takes the cameras' panel's place.

Every figure on the console is read at the shown moment from what the viewer itself uses: the fused track, the calibrated camera poses, his cut-outs in the recordings, the sync offsets, the scan's mesh. Speed, heading and metres walked come from the smoothed path on the floor (`pathLine.ts`; speed over 0.4 s), so they can differ a little from the raw track and from the forecast's own speed (the last half second). "North" is the room's own: the end the cameras named NW and NE hang at, not a surveyed bearing. What is staged on the console: the stage's name and number follow the script, not a running pipeline; before the lock the subject's panel says SEARCHING and a block runs along each camera's bar, although the track is there from the start; at the lock the cameras light up one after the other on the script's timing (0.11 s apart), their figures counting up; from 7.2 s, when the subject has faded out of the whole-room view and time is wound back, the two panels have nobody and search again (dashes, lamps off, the block running along the bars, SEARCHING, no dot on the map), although the track covers the moments the rewind runs through: read at the rewind's pace (19 s of the incident in 0.3 s) it was figures racing and lamps flipping. They go on searching until the replay reaches the subject's entry (0:04.2, at 7.65 s), where the cameras lock on once more, all four at once: bars and figures run out over 0.35 s, and a camera's lamp lights only when that camera has the subject; the line that crosses the map with the sweep and the ring that runs out from him at the lock are decoration.

**The dimension lines.** While the viewport holds the whole room (from 6.7 s, gone by 7.9 s) its three sizes are drawn on it the way a drawing gives them (`Demo2Dimensions.tsx`): a white line with an arrowhead at either end beside one edge of the room, a thin witness line from either end of that edge, and the figure in metres on a plate half way along. They come one after the other as one stroke, each traced by a point of light while its figure counts up and stops on the size: the height at the room's near right corner (3.0 M, there by 6.9 s), the width along its right end (4.8 M, by 7.1 s), the length along its far wall (13.6 M, by 7.35 s). All three stand for about a quarter of a second, then leave as the tracking shot dives in: height and width first, with the room's right end, the length last. The lines stand in the room (0.4 m outside the edge they measure) and are drawn where the viewport sees them, so they move with the picture. An upright window gets the same three from its own view of the room (`DIMENSIONS_WIDE`, `DIMENSIONS_TALL` in `demo2Script.ts`). They are for the look of a measured drawing and for whoever stops the video; in a 4:5 crop of a 16:9 recording only the middle of the length line and its figure are left.

What the figures are (`roomSize.ts`): length and width are those of the room's box as the viewer uses it everywhere (`roomConfig.interior`, set by hand on the scan: 13.55 m by 4.80 m). On the scan itself the end walls' main faces are 13.5 to 13.6 m apart; the orange wall and the window side's main surface are 4.85 to 4.87 m apart, and the box stops about 7 cm short of that surface, so the width reads 4.8 where a measure to that surface would read 4.9. The height is from the box's floor to the ceiling's own plane in the scan (`roomConfig.ceilingY`: where the scan's downward-facing triangles lie inside the box's footprint): 3.03 m, and 3.02 m from the scan's own floor. It is not the box's 3.13 m: the box's top is set a little above the ceiling so that the ceiling's triangles are inside it. So the console's top bar now reads 3.0 where it read 3.1. The viewer's own header outside the demo still prints the box (4.80 x 3.13 x 13.55 m). All of it rests on the scale of the Polycam LiDAR scan; nothing was checked against a tape measure in the room. What is staged: the figures counting up are an animation of measuring, not a measurement taking place; the sizes are known before the first line is drawn.

What is staged in it: the opening shows two moments of the recordings, 2.65 s apart, joined under the sweep's line: first 0:13.95 to 0:16.05 (he turns from the table and bends to the chair), then the recordings from 0:18.1 on. The two seconds between them, in which he stands bent over the chair, all but still, are not on the feeds; the 3D replay later in the walkthrough has them (under the free camera, nearly all of them in the X-ray look). The push into CAM 01's picture is framed by hand (`PUSH` in `demo2Script.ts`), and what it leaves out is where the reconstruction is weakest from that camera: the pillar the camera hangs beside, which the scan has torn and which the 3D view shows some 7% of the picture's width to the right of where the recording has it, and most of the ceiling. A strip of that pillar stays at the right edge of the recording; the 3D view has open room there. The darker band under the wireframe behind the wipe's line is a look, not data: the scan has its texture at full light everywhere. The viewer's own dashed sight lines are off while the viewport looks through CAM 01 (one from another camera would cross the 3D side of the picture) and come back as the view rises out of it. The title bar is only a title. No menu of analyses stands behind its reel: the names on it (`REEL` in `demo2Script.ts`) are names and nothing more, and the one it stops on is fixed. Its spinner and its check mark follow the demo clock (the cut-outs it "finds" are the real SAM 2.1 masks of the clip). "Predicted" is a big word for what the forecast is: plain dead reckoning on the fused track (position and velocity over the last half second), and the exit it points at is the door he came in through. The recording beside the tracking shot follows the shot, not a tracker: it is that of the camera whose line of sight the shot is on or nearest to. The shot's route is set by hand (`SPIN_E`, `SPIN_U`, `SPIN_D`, `SPIN_TOP` in `demo2Script.ts`: when it is where, and how far from him); only the lines of sight themselves come from the camera calibration and his tracked position. For about a second, high over his far side, no camera looks from where the shot is: there his body is the reconstruction alone, seen from above and small. The window wall is left open while the shot comes down through it to CAM 01 and stays open while it is on that camera's line (the right of the picture is empty there); it rises from the floor as the shot leaves that line. The timeline's figures are the reconstructed body baked at those instants, at the positions the track has for them; the five instants are picked by hand, a figure fades out while he walks within 0.9 m of it, and his pace drops to 0.3x so that he stays in the gap between two of them. Everything else is the viewer's own data at the shown instant: recordings, reconstruction, track, camera calibration, coverage.

The captions, the labels and the timeline's times are set in Inter, which ships with the app for this (`@fontsource-variable/inter`, its Latin file only; the browser fetches it when Demo 2 is first started, and the demo waits for it behind its loading card, for 4 s at most), so a recording of the demo looks the same on every machine. The console is set in JetBrains Mono, shipped and awaited the same way (`@fontsource-variable/jetbrains-mono`, its Latin file only). The names on the four recordings and on the cameras in the scene keep the viewer's own mono face. The top bar shows the replay's pace as a sign (rewind, play, fast) with a figure only where it is not real time.

The recordings of the opening are playing before the clock starts. Behind the loading card the director parks them `ROLL_IN` (1 s) ahead of the first frame, lets them play up to it with the shown time following them (nothing is asked of them while they start), and sets the clock's zero to the instant they are on that frame: the walkthrough opens on pictures that are moving, and no recording is sought as it opens. (Recordings that will not play within 4 s more are sought and started with the clock, as in the first walkthrough.)

The earlier footage of the opening (`LEAD_IN` in `demo2Script.ts`) comes from players of its own (`leadIn.ts`): a second, muted `<video>` per recording on the same file, in the page but out of sight, parked and started with the recordings behind the loading card. `DemoWall.tsx` draws their pictures over the recordings', right of the sweep's line (`leadIn` in the wall's state), and the director lets go of them when the line is through, at 2.1 s. The recordings themselves play on the clock's time from before the first frame and are simply there when the line uncovers them. One player per recording could not do this without standing still: it would have to jump from the one footage to the other, and a player that jumps shows one frame until it has found the new one. So for about three seconds (the second behind the loading card and the first 2.1 s) eight videos are decoded instead of four. All four of the second players or none: if one cannot be opened, is not on its frame when the recordings are (8 s), has not come along by the clock's start, or stops while it is on screen, all are closed, the wall shows the recordings' own pictures (0:16.6 on, where he stands nearly still) and the top bar their time.

While the recordings play the director seeks them only where the script itself jumps: a frame that took long is no reason to (they played on meanwhile). The feeds' own sync (`useVideoSync` in `CCTVFeed.tsx`) allows for this too. The clock's time is as old as the frame it was set on, so while the walkthrough lets the recordings play, the sync adds the time since (`demoLook.liveAt`) before it compares them with it; without that, one frame longer than 0.35 s had every recording sought back to where the clock was before that frame. Outside the walkthrough the sync is as it was. A recording that seeks for any other reason shows its last picture meanwhile; "NO SIGNAL" is left for a recording that has never had one. Stepped (`manual`), the second players are put on the exact frame like the recordings.

`demo2Script.ts` is the second script (same interface as the first, `scripts.ts` picks one by the store's `variant`), `Demo2Overlay.tsx` its overlay (the captions, the title bar and its reel, the labels of the wipe, the end card), `Demo2Console.tsx` the console round the picture (when its parts are on screen is the script's `consoleAt`), `Demo2Dimensions.tsx` the room's dimension lines (which edges and when: the script's `dimensionLines` and `dimensionsAt`; `Demo2Scene.tsx` places them in the room and hands their screen positions over in `demoLook.dims`) and `Demo2Scene.tsx` what it adds inside the canvas (sight lines, forecast, predicted route, exit pin, the timeline's figures and time stamps). `reconstruction/avatarBake.ts` bakes the subject's body (and what he holds) at any master time into plain geometry for those figures; the recording beside the tracking shot is drawn by `DemoWall.tsx` (the script names its camera: `pipCam`). A sight line is a tube whose radius grows with its distance from the viewpoint, so it is about four pixels wide along its whole length however close the shot comes to it, and it fades out just before the viewpoint. The window wall's rise is `windowRiseAt` in the script and `setWindowRise` in `scene/windowWallClip.ts` (a height up to which the scanned frames and the glass are drawn; without a script that asks for it the wall is drawn whole, as before). The wireframe behind the wipe is the room's wireframe twin (`scene/buildIntro.ts`) drawn over the textured room in a band of the screen (`uBuildSweep`: leading edge, trailing edge, strength); its lines are weighted by how large their triangles are on screen (`prepareBuildSweep` adds the vertex data for that, one pass over the scan when the demo prepares), so that fine or distant parts of the scan give a faint even glow instead of a white knot. A line is one device pixel wide whatever the picture's size, so the strength set in the script (`WIRE_STRENGTH`, for a picture 720 pixels high) is scaled by the picture's height in device pixels: a large or dense screen shows the same amount of line as a small one. The figure and the chair are not part of it.

The whole walkthrough is data: `src/features/demo/demoScript.ts` holds pure functions of the demo clock (camera path, incident time, room build, looks, captions), `DemoDirector.tsx` (inside the canvas) applies them every frame, `DemoWall.tsx` draws the four-feed wall and each camera's recording during the pass on a 2D canvas, `DemoPath.tsx` is the two-colour path on the floor (the fused track, baked into a distance field), `DemoOverlay.tsx` is the HUD, `labelFit.ts` keeps the scene's floating labels clear of the frame's edge, the captions and each other while the camera flies. Because nothing depends on anything but the clock, the walkthrough can also be stepped frame by frame: in a dev build `window.__sentryDemo.step(seconds)` shows any moment of it.

## Architecture

```
src/
  app/App.tsx                  layout + keyboard shortcuts
  store/useReplayStore.ts      master replay state (time, playback, camera mode, toggles, events)
  store/useViewStore.ts        viewer UI state (room bounds/status, coverage, ceiling, fly speed)
  hooks/useMasterClock.ts      the single rAF clock; nothing else advances time
  scene/                       Scene3D, RoomStage/RoomModel/ProceduralRoom, CameraControls (rig),
                               FreeFlyControls, CameraMarkers, SupplementalGeometry
  dashboard/                   Header, ViewerToolbar/HUD, CCTVPanel/CCTVFeed, ReplayTimeline, IncidentPanel
  types/security.ts            shared contracts
  features/demo/               demo mode: the two scripted 25-second walkthroughs (see Demo mode)
  features/sentry/             owned by Jason
```

**Replay sync.** `currentTime` is advanced only by `useMasterClock`. Each `<video>` follows it. Explicit seeks (`seekToken`) hard-seek the video. During playback, drift over 60 ms is corrected by nudging `playbackRate` ±8%, and drift over 350 ms is hard-seeked. This avoids constantly writing `video.currentTime`.

**Camera rig.** `CameraControls` is the only thing that moves the camera between modes. It animates to the target pose and only then mounts that mode's controller (OrbitControls / FreeFlyControls), so controllers never fight.

## Integration contract for the sentry feature (Jason)

`src/features/sentry/SceneActors.tsx` is a stub; replace it. It is rendered inside the `<Canvas>` (wrapped in an ErrorBoundary + Suspense) with:

```ts
interface SceneActorsProps {          // src/types/security.ts
  currentTime: number;                // master time, seconds
  xrayEnabled: boolean;
  sentryEnabled: boolean;
  roomBounds: RoomBounds | null;      // world-space, floor at y=0
  cameras: SecurityCamera[];
  cameraOffsets: Record<CameraId, number>;  // live sync offsets
}
```

- Derive **all** state from `currentTime` (deterministic seeking). For per-frame reads without re-rendering, use `useReplayStore.getState().currentTime` inside `useFrame`.
- Push data into the shell through the store:
  - `useReplayStore.getState().setEvents(events)`: timeline markers, incident log, jump-to-event
  - `setActiveSubjectCount(n)`: header counter
  - `setSelectedEntity({ id, label, kind, details })`: incident panel "Selection"
- Camera IDs are stable: `CAMERA_IDS = ["cam1","cam2","cam3","cam4"]` / `CameraId` (in `types/security.ts`). Use them in `PersonKeyframe.visibleCameras` and in `EntityCameraVisibility` (master time + normalized bbox per camera).
- Video ↔ master time: `useReplayStore.getState().getVideoTime(cameraId, masterTime?)` and `getCameraCoverage(masterTime?)`, which tells you which cameras have footage at a given time. The store also has `cameraOffsets` and `feeds` (status + duration per camera). Tracking detected in a video at time `v` happened at master time `v - offset`.
- Real-person annotations: `PersonObservation` / `PersonAnnotationDataset` (types/security.ts), live in `useAnnotationStore` (`features/annotation/`), committed in `src/data/person-annotations.json`. They are master-time floor positions from human clicks, not tracking output.
- Coordinates: meters, Y-up, room floor at y = 0, same space as `config/cameras.ts`.
- Dev console: `window.__sentry.replay.getState()` / `.view` / `.viewport.camera`.

## AI Investigator (NVIDIA Nemotron)

An autonomous, tool-calling investigation agent (`server/investigator.ts`, served by the Vite dev server at `POST /api/investigate`).

1. `cp .env.example .env` and set `NVIDIA_API_KEY` (server-side only — never `VITE_`-prefixed). Optional `NVIDIA_MODEL` (default `nvidia/nemotron-3-super-120b-a12b`).
2. `npm run dev`, click **AI INVESTIGATOR → ANALYZE INCIDENT**.

Nemotron calls read-only tools over the project's real data (`getIncidentOverview`, `getIncidentEvents`, `getSubjectTrajectory`, `getCameraObservations`, `getObjectMovements`, `getEvidenceAtTime`, `getSpatialContext`) and finishes with `createInvestigationReport`, which is schema-validated (camera IDs, timestamps and event IDs must exist). The panel streams the real tool trace; clicking a report event seeks the shared master timeline. No footage is sent — only compact structured metadata. Bounded loop: 12 model turns / 16 tool calls, 90 s timeouts, retries on 429/5xx.

### Deploying to Vercel

`vercel.json` builds the static app (`dist/`) and deploys `api/investigate.mjs`, the AI Investigator agent pre-bundled into one file from `server/vercel/entry.ts` (rebuild it with `npm run build:api` after changing the server code or incident data).

In the Vercel project settings, set **Environment Variables**: `NVIDIA_API_KEY` (required), `NVIDIA_MODEL`, `NVIDIA_FALLBACK_MODEL`, `NVIDIA_BASE_URL` (optional). The key stays server-side.

The CCTV recordings (`public/videos/*.mov`) are not in git (private footage, about 240 MB). Without them the 3D room, tracking and AI Investigator work, but the CCTV feeds are empty. To show the feeds on a hosted demo, upload the videos to a private store and point `videoUrl` in `src/config/cameras.ts` at them.
