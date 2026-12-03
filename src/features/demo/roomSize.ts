import { roomConfig } from "../../config/roomConfig";
import { useViewStore } from "../../store/useViewStore";

/**
 * The room's size as the walkthrough states it (m): its length (along z), its width (along x) and its height
 * from the floor to the ceiling. Length and width are those of the room's box as the viewer publishes it
 * (roomConfig.interior, moved to the room's own frame). That box's top is set above the ceiling, so the
 * height is taken to the ceiling's own plane in the scan, where that is known (roomConfig.ceilingY) and the
 * scan is what is shown, upright. Null until the room is there.
 */
export function roomSize(): { length: number; width: number; height: number } | null {
  const { roomBounds, roomStatus } = useViewStore.getState();
  if (!roomBounds) return null;
  const [width, box, length] = roomBounds.size;
  const { interior, ceilingY, transform } = roomConfig;
  let height = box;
  if (roomStatus === "loaded" && interior && ceilingY !== null && transform.rotationDeg.every((d) => d === 0)) {
    const scaleY = Array.isArray(transform.scale) ? transform.scale[1] : transform.scale;
    const above = (interior.max[1] - ceilingY) * scaleY;
    if (above > 0 && above < box) height = box - above;
  }
  return { length, width, height };
}

/** A length in metres to one decimal, as its figure (13.55 reads 13.6, whichever side of it its float fell). */
export const metres = (v: number) => (Math.round(v * 10 + 1e-6) / 10).toFixed(1);
