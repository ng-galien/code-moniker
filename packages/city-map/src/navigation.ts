import { MOUSE, TOUCH } from "three";
import type { OrbitControls } from "three/addons/controls/OrbitControls.js";

export type MapGesture = "pan" | "rotate";

/** Map conventions: one pointer translates; rotation is an explicit visible mode. */
export function configureMapGesture(controls: OrbitControls, mode: MapGesture) {
  controls.enablePan = true;
  controls.screenSpacePanning = false;
  controls.mouseButtons.LEFT = mode === "pan" ? MOUSE.PAN : MOUSE.ROTATE;
  controls.mouseButtons.RIGHT = mode === "pan" ? MOUSE.ROTATE : MOUSE.PAN;
  controls.mouseButtons.MIDDLE = MOUSE.DOLLY;
  controls.touches.ONE = mode === "pan" ? TOUCH.PAN : TOUCH.ROTATE;
  controls.touches.TWO = TOUCH.DOLLY_PAN;
}

/** A drag returning to its origin is still a drag, not a selection click. */
export function createSelectionGesture() {
  let startX = 0,
    startY = 0,
    moved = false,
    primary = false;
  const pointers = new Set<number>();
  return {
    begin(id: number, x: number, y: number, button: number) {
      if (!pointers.size) {
        startX = x;
        startY = y;
        moved = false;
        primary = button === 0;
      }
      pointers.add(id);
      if (pointers.size > 1) moved = true;
    },
    move(x: number, y: number) {
      if (pointers.size && Math.hypot(x - startX, y - startY) > 5) moved = true;
    },
    end(id: number) {
      pointers.delete(id);
    },
    cancel() {
      pointers.clear();
      moved = true;
    },
    canSelect() {
      return primary && !moved && pointers.size === 0;
    },
    active() {
      return pointers.size > 0;
    },
  };
}
