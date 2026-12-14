/**
 * What the viewer's POINT CLOUD scan asks of the subject's body this frame (PointCloudScan writes it, AvatarLayer
 * reads it while no walkthrough is running; the walkthrough has its own, demoLook). Same meaning as demoLook's
 * fields: the X-ray shell over the whole body at `hologram` 0..1, `hideBody` leaves the textured body out under
 * it, `holoBand` is the world height of its bright band, and `dots` 0..1 is the dot-matrix build's progress
 * (-1: none).
 */
export const scanLook = { hologram: 0, hideBody: false, holoStyle: 1, holoWhite: 0, holoBand: -10, dots: -1 };

export function resetScanLook() {
  scanLook.hologram = 0;
  scanLook.hideBody = false;
  scanLook.holoBand = -10;
  scanLook.dots = -1;
}
