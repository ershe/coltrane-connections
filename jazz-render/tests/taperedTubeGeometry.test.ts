import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { createTaperedTubeGeometry } from "../src/projects/fresh-reset/utils/taperedTubeGeometry.ts";

function getRingRadius(
  positions: Float32Array,
  ringIndex: number,
  radialSegments: number,
  axisPoint: THREE.Vector3,
): number {
  const vertexIndex = ringIndex * (radialSegments + 1);
  const offset = vertexIndex * 3;
  return Math.hypot(
    positions[offset] - axisPoint.x,
    positions[offset + 1] - axisPoint.y,
    positions[offset + 2] - axisPoint.z,
  );
}

test("createTaperedTubeGeometry tapers monotonically from startRadius to endRadius", () => {
  const start = new THREE.Vector3(0, 0, 0);
  const end = new THREE.Vector3(100, 0, 0);
  const radialSegments = 6;
  const tubularSegments = 8;

  const geometry = createTaperedTubeGeometry({
    start,
    end,
    startRadius: 1.0,
    endRadius: 0.2,
    tubularSegments,
    radialSegments,
  });

  const posAttr = geometry.getAttribute("position") as THREE.BufferAttribute;
  const positions = posAttr.array as Float32Array;
  const index = geometry.getIndex();

  assert.ok(index && index.count === tubularSegments * radialSegments * 6);

  const rStart = getRingRadius(positions, 0, radialSegments, start);
  const rMid = getRingRadius(
    positions,
    tubularSegments / 2,
    radialSegments,
    new THREE.Vector3(50, 0, 0),
  );
  const rEnd = getRingRadius(positions, tubularSegments, radialSegments, end);

  assert.ok(Math.abs(rStart - 1.0) < 1e-5);
  assert.ok(Math.abs(rMid - 0.6) < 1e-5);
  assert.ok(Math.abs(rEnd - 0.2) < 1e-5);
});

test("createTaperedTubeGeometry supports symmetric waist taper for record clumps", () => {
  const start = new THREE.Vector3(0, 10, 0);
  const end = new THREE.Vector3(0, 50, 0);
  const radialSegments = 6;
  const tubularSegments = 8;

  const geometry = createTaperedTubeGeometry({
    start,
    end,
    startRadius: 1.0,
    endRadius: 1.0,
    waistRadius: 0.25,
    tubularSegments,
    radialSegments,
  });

  const posAttr = geometry.getAttribute("position") as THREE.BufferAttribute;
  const positions = posAttr.array as Float32Array;

  const rStart = getRingRadius(positions, 0, radialSegments, start);
  const rMid = getRingRadius(
    positions,
    tubularSegments / 2,
    radialSegments,
    new THREE.Vector3(0, 30, 0),
  );
  const rEnd = getRingRadius(positions, tubularSegments, radialSegments, end);

  assert.ok(Math.abs(rStart - 1.0) < 1e-5);
  assert.ok(Math.abs(rMid - 0.25) < 1e-5);
  assert.ok(Math.abs(rEnd - 1.0) < 1e-5);
});
