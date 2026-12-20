import test from "node:test";
import assert from "node:assert/strict";
import { MOUSE, TOUCH } from "three";
import {
  configureMapGesture,
  createSelectionGesture,
} from "../dist/navigation.js";

test("map defaults to pan and provides explicit mouse/touch rotation", () => {
  const controls = { mouseButtons: {}, touches: {} };
  configureMapGesture(controls, "pan");
  assert.equal(controls.mouseButtons.LEFT, MOUSE.PAN);
  assert.equal(controls.mouseButtons.RIGHT, MOUSE.ROTATE);
  assert.equal(controls.touches.ONE, TOUCH.PAN);
  assert.equal(controls.touches.TWO, TOUCH.DOLLY_PAN);
  assert.equal(controls.screenSpacePanning, false);
  configureMapGesture(controls, "rotate");
  assert.equal(controls.mouseButtons.LEFT, MOUSE.ROTATE);
  assert.equal(controls.touches.ONE, TOUCH.ROTATE);
  assert.equal(controls.mouseButtons.RIGHT, MOUSE.PAN);
});

test("only a stationary primary click selects, never a drag or cancelled gesture", () => {
  const g = createSelectionGesture();
  g.begin(1, 0, 0, 0);
  g.move(2, 1);
  g.end(1);
  assert.equal(g.canSelect(), true);
  g.begin(1, 0, 0, 0);
  g.move(30, 10);
  g.move(0, 0);
  g.end(1);
  assert.equal(g.canSelect(), false);
  g.begin(1, 0, 0, 2);
  g.end(1);
  assert.equal(g.canSelect(), false);
  g.begin(1, 0, 0, 0);
  g.cancel();
  assert.equal(g.canSelect(), false);
});

test("multitouch zoom cannot accidentally select a building", () => {
  const g = createSelectionGesture();
  g.begin(1, 0, 0, 0);
  g.begin(2, 1, 1, 0);
  g.end(1);
  g.end(2);
  assert.equal(g.active(), false);
  assert.equal(g.canSelect(), false);
});
