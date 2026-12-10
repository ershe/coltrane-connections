import * as THREE from "three";

export interface TaperedTubeOptions {
  readonly start: THREE.Vector3;
  readonly end: THREE.Vector3;
  readonly startRadius: number;
  readonly endRadius: number;
  readonly waistRadius?: number;
  readonly tubularSegments: number;
  readonly radialSegments: number;
}

/**
 * Builds a tapered cylindrical BufferGeometry between `start` and `end`.
 * When `waistRadius` is provided, the radius flares at both endpoints and
 * narrows toward the midpoint; otherwise it tapers monotonically from
 * `startRadius` to `endRadius`.
 */
export function createTaperedTubeGeometry({
  start,
  end,
  startRadius,
  endRadius,
  waistRadius,
  tubularSegments,
  radialSegments,
}: TaperedTubeOptions): THREE.BufferGeometry {
  const direction = new THREE.Vector3().subVectors(end, start);
  const length = direction.length();
  const safeDirection =
    length > 0 ? direction.divideScalar(length) : new THREE.Vector3(0, 1, 0);

  const up =
    Math.abs(safeDirection.y) < 0.99
      ? new THREE.Vector3(0, 1, 0)
      : new THREE.Vector3(1, 0, 0);
  const normal = new THREE.Vector3().crossVectors(safeDirection, up).normalize();
  const binormal = new THREE.Vector3()
    .crossVectors(safeDirection, normal)
    .normalize();

  const ringStride = radialSegments + 1;
  const vertexCount = (tubularSegments + 1) * ringStride;
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const indices: number[] = [];

  const center = new THREE.Vector3();
  const radialDir = new THREE.Vector3();

  for (let i = 0; i <= tubularSegments; i++) {
    const t = i / tubularSegments;
    center.copy(start).addScaledVector(safeDirection, length * t);

    let radius: number;
    if (waistRadius !== undefined) {
      const edgeBias = (2 * t - 1) * (2 * t - 1);
      const endpointRadius = startRadius + (endRadius - startRadius) * t;
      radius = waistRadius + (endpointRadius - waistRadius) * edgeBias;
    } else {
      radius = startRadius + (endRadius - startRadius) * t;
    }

    for (let j = 0; j <= radialSegments; j++) {
      const theta = (j / radialSegments) * Math.PI * 2;
      const cosTheta = Math.cos(theta);
      const sinTheta = Math.sin(theta);

      radialDir
        .set(0, 0, 0)
        .addScaledVector(normal, cosTheta)
        .addScaledVector(binormal, sinTheta);

      const offset = (i * ringStride + j) * 3;
      positions[offset] = center.x + radialDir.x * radius;
      positions[offset + 1] = center.y + radialDir.y * radius;
      positions[offset + 2] = center.z + radialDir.z * radius;

      normals[offset] = radialDir.x;
      normals[offset + 1] = radialDir.y;
      normals[offset + 2] = radialDir.z;
    }
  }

  for (let i = 0; i < tubularSegments; i++) {
    for (let j = 0; j < radialSegments; j++) {
      const a = i * ringStride + j;
      const b = (i + 1) * ringStride + j;
      const c = (i + 1) * ringStride + (j + 1);
      const d = i * ringStride + (j + 1);
      indices.push(a, b, d, b, c, d);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  geometry.setIndex(indices);
  return geometry;
}
