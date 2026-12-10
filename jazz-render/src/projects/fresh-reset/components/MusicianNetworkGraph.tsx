import { useEffect, useMemo, useRef, useState } from "react";
import {
  Box,
  ChevronDown,
  ChevronUp,
  Compass,
  Crosshair,
  Eye,
  Minus,
  Plus,
  RotateCcw,
} from "lucide-react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import SpriteText from "three-spritetext";
import {
  CAMERA_CONFIG,
  GRAPH_LAYOUT_CONFIG,
  LINK_VISUAL_CONFIG,
  NODE_VISUAL_CONFIG,
  ROLE_COLORS,
} from "../constants/networkGraph";
import type {
  MusicianGraphData,
  MusicianNode,
  MusicianRole,
  RecordClump,
} from "../types/network";
import { getNodeRadius, yearToRadius } from "../utils/networkLayout";
import { createTaperedTubeGeometry } from "../utils/taperedTubeGeometry";

function getEndpointId(endpoint: string | MusicianNode): string {
  return typeof endpoint === "string" ? endpoint : endpoint.id;
}

/**
 * Injects per-instance `aOpacity` attribute support into a Three.js material
 * so all nodes can dim individually in a single instanced draw call.
 */
function attachInstancedOpacityShader(
  material: THREE.Material,
  cacheKey: string,
  graphicShading = false,
): void {
  material.customProgramCacheKey = () => cacheKey;
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        graphicShading
          ? "#include <common>\nattribute float aOpacity;\nvarying float vInstanceOpacity;\nvarying vec3 vWorldNormal;\nvarying vec3 vSunDir;\nvarying float vIsSun;"
          : "#include <common>\nattribute float aOpacity;\nvarying float vInstanceOpacity;",
      )
      .replace(
        "#include <begin_vertex>",
        graphicShading
          ? "vInstanceOpacity = aOpacity;\nvec3 sunWorldCenter = (instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;\nfloat sunCenterDist = length(sunWorldCenter);\nvIsSun = sunCenterDist < 0.001 ? 1.0 : 0.0;\nvSunDir = sunCenterDist < 0.001 ? vec3(0.0, 1.0, 0.0) : (-sunWorldCenter / sunCenterDist);\nvWorldNormal = normalize(mat3(instanceMatrix) * normal);\n#include <begin_vertex>"
          : "vInstanceOpacity = aOpacity;\n#include <begin_vertex>",
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        graphicShading
          ? "#include <common>\nvarying float vInstanceOpacity;\nvarying vec3 vWorldNormal;\nvarying vec3 vSunDir;\nvarying float vIsSun;"
          : "#include <common>\nvarying float vInstanceOpacity;",
      )
      .replace(
        "#include <color_fragment>",
        graphicShading
          ? "#include <color_fragment>\nif (vIsSun > 0.5) {\n  diffuseColor.rgb *= 1.08;\n} else {\n  float sunNdl = dot(normalize(vWorldNormal), normalize(vSunDir));\n  float sunShade = mix(0.62, 1.06, smoothstep(-0.08, 0.14, sunNdl));\n  diffuseColor.rgb *= sunShade;\n}\ndiffuseColor.a *= vInstanceOpacity;"
          : "#include <color_fragment>\ndiffuseColor.a *= vInstanceOpacity;",
      );
  };
}

function createGraphicInstancedOpacityMaterial(
  params: THREE.MeshBasicMaterialParameters,
): THREE.MeshBasicMaterial {
  const material = new THREE.MeshBasicMaterial(params);
  attachInstancedOpacityShader(material, "graphic-instanced-opacity-v1", true);
  return material;
}

function createOutlineInstancedOpacityMaterial(
  params: THREE.MeshBasicMaterialParameters,
): THREE.MeshBasicMaterial {
  const material = new THREE.MeshBasicMaterial(params);
  attachInstancedOpacityShader(material, "instanced-opacity-v1", false);
  return material;
}

function createDistanceCulledLinkMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
    uniforms: {
      uFocusPoint: { value: new THREE.Vector3(0, 0, 0) },
      uNearDistance: { value: LINK_VISUAL_CONFIG.cullNearDistance },
      uFarDistance: { value: LINK_VISUAL_CONFIG.cullFarDistance },
      uBaseOpacity: { value: LINK_VISUAL_CONFIG.backgroundDefaultOpacity },
    },
    vertexShader: /* glsl */ `
      uniform vec3 uFocusPoint;
      uniform float uNearDistance;
      uniform float uFarDistance;

      attribute vec3 color;

      varying vec3 vColor;
      varying float vDistanceFade;

      void main() {
        vColor = color;
        float dist = distance(position, uFocusPoint);
        float fade = 1.0 - smoothstep(uNearDistance, uFarDistance, dist);
        vDistanceFade = fade;

        if (fade <= ${LINK_VISUAL_CONFIG.cullAlphaCutoff.toFixed(2)}) {
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          return;
        }

        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uBaseOpacity;

      varying vec3 vColor;
      varying float vDistanceFade;

      void main() {
        float finalAlpha = vDistanceFade * uBaseOpacity;
        if (finalAlpha <= ${LINK_VISUAL_CONFIG.cullAlphaCutoff.toFixed(2)}) {
          discard;
        }
        gl_FragColor = vec4(vColor, finalAlpha);
      }
    `,
  });
}

function disposeObjectTree(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (
      obj instanceof THREE.Mesh ||
      obj instanceof THREE.Line ||
      obj instanceof THREE.LineSegments ||
      obj instanceof THREE.Points
    ) {
      obj.geometry.dispose();
      const materials = Array.isArray(obj.material)
        ? obj.material
        : [obj.material];
      for (const mat of materials) {
        mat.dispose();
      }
    } else if (obj instanceof THREE.Sprite) {
      const spriteMat = obj.material;
      spriteMat.map?.dispose();
      spriteMat.dispose();
    }
  });
}

function buildYearGuideGroup(): THREE.Group {
  const group = new THREE.Group();
  const ringMaterial = new THREE.LineBasicMaterial({
    color: NODE_VISUAL_CONFIG.guideRingColor,
    transparent: true,
    opacity: NODE_VISUAL_CONFIG.guideRingOpacity,
    depthWrite: false,
  });

  for (const year of GRAPH_LAYOUT_CONFIG.guideYears) {
    const radius = yearToRadius(year);
    const segments = NODE_VISUAL_CONFIG.guideRingSegments;
    const points: THREE.Vector3[] = [];
    for (let i = 0; i <= segments; i++) {
      const theta = (i / segments) * Math.PI * 2;
      points.push(
        new THREE.Vector3(
          Math.cos(theta) * radius,
          0,
          Math.sin(theta) * radius,
        ),
      );
    }
    const lineGeometry = new THREE.BufferGeometry().setFromPoints(points);
    group.add(new THREE.Line(lineGeometry, ringMaterial));

    const yearLabel = new SpriteText(String(year));
    yearLabel.color = NODE_VISUAL_CONFIG.guideLabelColor;
    yearLabel.textHeight = NODE_VISUAL_CONFIG.guideLabelHeight;
    yearLabel.fontFace = NODE_VISUAL_CONFIG.fontFace;
    yearLabel.backgroundColor = "rgba(2, 6, 23, 0.7)";
    yearLabel.padding = NODE_VISUAL_CONFIG.guideLabelPadding;
    yearLabel.position.set(radius, NODE_VISUAL_CONFIG.guideLabelOffsetY, 0);
    group.add(yearLabel);
  }

  return group;
}

function createAxisLabel(text: string): SpriteText {
  const label = new SpriteText(text);
  label.color = NODE_VISUAL_CONFIG.axisLabelColor;
  label.textHeight = NODE_VISUAL_CONFIG.axisLabelHeight;
  label.fontFace = NODE_VISUAL_CONFIG.fontFace;
  label.backgroundColor = "rgba(2, 6, 23, 0.45)";
  label.padding = 0.8;
  return label;
}

function buildCoordinateAxesGroup(): THREE.Group {
  const group = new THREE.Group();
  const { axisExtentXZ, axisExtentY, axisTickStep } = NODE_VISUAL_CONFIG;

  const axisMaterial = new THREE.LineBasicMaterial({
    color: NODE_VISUAL_CONFIG.axisLineColor,
    transparent: true,
    opacity: NODE_VISUAL_CONFIG.axisLineOpacity,
    depthWrite: false,
  });

  const axes: Array<{
    axis: "x" | "y" | "z";
    extent: number;
    start: THREE.Vector3;
    end: THREE.Vector3;
  }> = [
    {
      axis: "x",
      extent: axisExtentXZ,
      start: new THREE.Vector3(-axisExtentXZ, 0, 0),
      end: new THREE.Vector3(axisExtentXZ, 0, 0),
    },
    {
      axis: "y",
      extent: axisExtentY,
      start: new THREE.Vector3(0, -axisExtentY, 0),
      end: new THREE.Vector3(0, axisExtentY, 0),
    },
    {
      axis: "z",
      extent: axisExtentXZ,
      start: new THREE.Vector3(0, 0, -axisExtentXZ),
      end: new THREE.Vector3(0, 0, axisExtentXZ),
    },
  ];

  for (const { axis, extent, start, end } of axes) {
    const geometry = new THREE.BufferGeometry().setFromPoints([start, end]);
    group.add(new THREE.Line(geometry, axisMaterial));

    const posEndLabel = createAxisLabel(`+${axis.toUpperCase()}`);
    const negEndLabel = createAxisLabel(`-${axis.toUpperCase()}`);
    if (axis === "x") {
      posEndLabel.position.set(extent + 14, -4, 0);
      negEndLabel.position.set(-extent - 14, -4, 0);
    } else if (axis === "y") {
      posEndLabel.position.set(0, extent + 10, 0);
      negEndLabel.position.set(0, -extent - 10, 0);
    } else {
      posEndLabel.position.set(0, -4, extent + 14);
      negEndLabel.position.set(0, -4, -extent - 14);
    }
    group.add(posEndLabel);
    group.add(negEndLabel);

    for (let v = axisTickStep; v < extent; v += axisTickStep) {
      for (const sign of [1, -1] as const) {
        const coord = v * sign;
        const tickLabel = createAxisLabel(
          `${axis}:${coord > 0 ? `+${coord}` : coord}`,
        );
        if (axis === "x") {
          tickLabel.position.set(coord, -5, 0);
        } else if (axis === "y") {
          tickLabel.position.set(8, coord, 0);
        } else {
          tickLabel.position.set(0, -5, coord);
        }
        group.add(tickLabel);
      }
    }
  }

  return group;
}

function computeFramingPose(
  members: readonly MusicianNode[],
  minDistance: number,
  maxDistance: number,
  elevationOffsetY: number,
  aspect: number,
): { endPos: THREE.Vector3; endTarget: THREE.Vector3 } {
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const member of members) {
    cx += member.x ?? 0;
    cy += member.y ?? 0;
    cz += member.z ?? 0;
  }
  cx /= members.length;
  cy /= members.length;
  cz /= members.length;

  let maxRadius: number = CAMERA_CONFIG.minClumpRadius;
  for (const member of members) {
    const distance = Math.hypot(
      (member.x ?? 0) - cx,
      (member.y ?? 0) - cy,
      (member.z ?? 0) - cz,
    );
    if (distance > maxRadius) maxRadius = distance;
  }

  const halfVerticalFov = THREE.MathUtils.degToRad(CAMERA_CONFIG.fov * 0.5);
  const halfHorizontalFov = Math.atan(
    Math.tan(halfVerticalFov) * Math.max(0.4, aspect),
  );
  const limitingHalfFov = Math.min(halfVerticalFov, halfHorizontalFov);
  const fitDistance =
    (maxRadius * CAMERA_CONFIG.framingMarginScale) /
    Math.max(0.15, Math.sin(limitingHalfFov));

  const viewDistance = Math.min(
    maxDistance,
    Math.max(
      minDistance,
      maxRadius * CAMERA_CONFIG.clumpViewDistanceScale,
      fitDistance,
    ),
  );
  const length = Math.hypot(cx, cy, cz);
  const dirX = length < 0.001 ? 0 : cx / length;
  const dirY = length < 0.001 ? 0 : cy / length;
  const dirZ = length < 0.001 ? 1 : cz / length;

  return {
    endPos: new THREE.Vector3(
      cx + dirX * viewDistance,
      cy + dirY * viewDistance * CAMERA_CONFIG.clumpElevationScaleY + elevationOffsetY,
      cz + dirZ * viewDistance,
    ),
    endTarget: new THREE.Vector3(cx, cy, cz),
  };
}

interface MusicianNetworkGraphProps {
  readonly graphData: MusicianGraphData;
  readonly selectedNodeId?: string | null;
  readonly activeRecord?: RecordClump | null;
  readonly roleFilter?: MusicianRole | "All";
  readonly onSelectNode?: (node: MusicianNode | null) => void;
}

interface CameraTweenState {
  active: boolean;
  startTimeMs: number;
  durationMs: number;
  startPos: THREE.Vector3;
  endPos: THREE.Vector3;
  startTarget: THREE.Vector3;
  endTarget: THREE.Vector3;
}

interface SceneHandles {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  readonly nodeMesh: THREE.InstancedMesh;
  readonly nodeMaterial: THREE.MeshBasicMaterial;
  readonly outlineMaterial: THREE.MeshBasicMaterial;
  readonly opacityAttr: THREE.InstancedBufferAttribute;
  readonly subOpacityAttr: THREE.InstancedBufferAttribute;
  readonly subSpokesOpacityAttr: THREE.BufferAttribute;
  readonly subNodeParentIndex: Int32Array;
  readonly subSpokeParentIndex: Int32Array;
  readonly baseLinksMaterial: THREE.ShaderMaterial;
  readonly activeLinksGroup: THREE.Group;
  readonly overlayGroup: THREE.Group;
  readonly labelGroup: THREE.Group;
  readonly ringPool: THREE.Mesh[];
  readonly selectedRingMaterial: THREE.MeshBasicMaterial;
  readonly recordRingMaterial: THREE.MeshBasicMaterial;
  readonly ringGeometry: THREE.RingGeometry;
  readonly labelCache: Map<string, SpriteText>;
}

export default function MusicianNetworkGraph({
  graphData,
  selectedNodeId,
  activeRecord,
  roleFilter = "All",
  onSelectNode,
}: MusicianNetworkGraphProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const handlesRef = useRef<SceneHandles | null>(null);
  const onSelectNodeRef = useRef(onSelectNode);
  const hoveredInstanceIdRef = useRef<number | null>(null);
  const targetBaseLinkOpacityRef = useRef<number>(
    LINK_VISUAL_CONFIG.backgroundDefaultOpacity,
  );
  const cameraTweenRef = useRef<CameraTweenState>({
    active: false,
    startTimeMs: 0,
    durationMs: 0,
    startPos: new THREE.Vector3(),
    endPos: new THREE.Vector3(),
    startTarget: new THREE.Vector3(),
    endTarget: new THREE.Vector3(),
  });

  const [hoveredNode, setHoveredNode] = useState<MusicianNode | null>(null);
  const [controlsOpen, setControlsOpen] = useState(true);

  useEffect(() => {
    onSelectNodeRef.current = onSelectNode;
  }, [onSelectNode]);

  const activeRecordMemberSet = useMemo(() => {
    if (!activeRecord) return null;
    return new Set(activeRecord.musicianIds);
  }, [activeRecord]);

  const nodeIndexById = useMemo(() => {
    const map = new Map<string, number>();
    graphData.nodes.forEach((node, index) => {
      map.set(node.id, index);
    });
    return map;
  }, [graphData.nodes]);

  const highFrequencyNodes = useMemo(() => {
    return graphData.nodes
      .filter(
        (node) =>
          node.isColtrane ||
          node.sessionCount >= NODE_VISUAL_CONFIG.highFrequencySessionThreshold,
      )
      .sort((a, b) => {
        if (a.isColtrane !== b.isColtrane) return a.isColtrane ? -1 : 1;
        return b.sessionCount - a.sessionCount;
      })
      .slice(0, NODE_VISUAL_CONFIG.maxHighFrequencyLabels);
  }, [graphData.nodes]);

  // Mount-level Three.js initialization (runs once per graphData load, never on selection)
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const rect = container.getBoundingClientRect();
    const initialWidth = Math.max(1, Math.floor(rect.width || CAMERA_CONFIG.defaultWidth));
    const initialHeight = Math.max(1, Math.floor(rect.height || CAMERA_CONFIG.defaultHeight));

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(NODE_VISUAL_CONFIG.backgroundColor);

    const camera = new THREE.PerspectiveCamera(
      CAMERA_CONFIG.fov,
      initialWidth / initialHeight,
      CAMERA_CONFIG.near,
      CAMERA_CONFIG.far,
    );
    camera.position.set(
      CAMERA_CONFIG.initialX,
      CAMERA_CONFIG.initialY,
      CAMERA_CONFIG.initialZ,
    );

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: "high-performance",
    });
    renderer.setPixelRatio(
      Math.min(window.devicePixelRatio, CAMERA_CONFIG.maxPixelRatio),
    );
    renderer.setSize(initialWidth, initialHeight);
    renderer.domElement.style.display = "block";
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    renderer.domElement.style.touchAction = "none";
    container.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = CAMERA_CONFIG.dampingFactor;
    controls.rotateSpeed = CAMERA_CONFIG.rotateSpeed;
    controls.zoomSpeed = CAMERA_CONFIG.zoomSpeed;
    controls.panSpeed = CAMERA_CONFIG.panSpeed;

    let isOrbiting = false;
    const handleControlsStart = () => {
      cameraTweenRef.current.active = false;
      isOrbiting = true;
    };
    const handleControlsEnd = () => {
      isOrbiting = false;
    };
    controls.addEventListener("start", handleControlsStart);
    controls.addEventListener("end", handleControlsEnd);

    // Static chronological year rings & labels
    const guideGroup = buildYearGuideGroup();
    scene.add(guideGroup);

    // Subtle 3D X/Y/Z coordinate axes & tick labels
    const axesGroup = buildCoordinateAxesGroup();
    scene.add(axesGroup);

    // High-resolution instanced nodes and dark outline spheres
    const nodeCount = graphData.nodes.length;
    const sphereGeometry = new THREE.SphereGeometry(
      1,
      NODE_VISUAL_CONFIG.sphereWidthSegments,
      NODE_VISUAL_CONFIG.sphereHeightSegments,
    );
    const opacityArray = new Float32Array(Math.max(1, nodeCount)).fill(1);
    const opacityAttr = new THREE.InstancedBufferAttribute(opacityArray, 1);
    opacityAttr.setUsage(THREE.DynamicDrawUsage);
    sphereGeometry.setAttribute("aOpacity", opacityAttr);

    // Default to opaque so GPU early-Z culling skips occluded fragments when unfocused
    const nodeMaterial = createGraphicInstancedOpacityMaterial({
      transparent: false,
      depthWrite: true,
    });
    const outlineMaterial = createOutlineInstancedOpacityMaterial({
      color: NODE_VISUAL_CONFIG.backgroundColor,
      side: THREE.BackSide,
      transparent: false,
      depthWrite: true,
      opacity: NODE_VISUAL_CONFIG.borderOpacity,
    });

    const nodeMesh = new THREE.InstancedMesh(
      sphereGeometry,
      nodeMaterial,
      Math.max(1, nodeCount),
    );
    const outlineMesh = new THREE.InstancedMesh(
      sphereGeometry,
      outlineMaterial,
      Math.max(1, nodeCount),
    );
    nodeMesh.count = nodeCount;
    outlineMesh.count = nodeCount;
    nodeMesh.frustumCulled = false;
    outlineMesh.frustumCulled = false;

    const dummy = new THREE.Object3D();
    const instanceColor = new THREE.Color();

    for (let i = 0; i < nodeCount; i++) {
      const node = graphData.nodes[i];
      const x = node.x ?? 0;
      const y = node.y ?? 0;
      const z = node.z ?? 0;
      const radius = getNodeRadius(node);

      dummy.position.set(x, y, z);
      dummy.scale.setScalar(radius);
      dummy.updateMatrix();
      nodeMesh.setMatrixAt(i, dummy.matrix);

      dummy.scale.setScalar(radius * NODE_VISUAL_CONFIG.outlineScaleMultiplier);
      dummy.updateMatrix();
      outlineMesh.setMatrixAt(i, dummy.matrix);

      instanceColor.set(
        node.isColtrane
          ? NODE_VISUAL_CONFIG.coltraneColor
          : ROLE_COLORS[node.role],
      );
      nodeMesh.setColorAt(i, instanceColor);
    }

    nodeMesh.instanceMatrix.needsUpdate = true;
    outlineMesh.instanceMatrix.needsUpdate = true;
    if (nodeMesh.instanceColor) {
      nodeMesh.instanceColor.needsUpdate = true;
    }
    if (nodeCount > 0) {
      nodeMesh.computeBoundingSphere();
      outlineMesh.computeBoundingSphere();
    }

    scene.add(outlineMesh);
    scene.add(nodeMesh);

    // Radial year sub-nodes & spokes for multi-year collaborators
    const subNodes: Array<{
      parentIndex: number;
      x: number;
      y: number;
      z: number;
      radius: number;
      color: THREE.Color;
    }> = [];
    const subSpokes: Array<{
      parentIndex: number;
      start: THREE.Vector3;
      end: THREE.Vector3;
      color: THREE.Color;
    }> = [];

    for (let i = 0; i < nodeCount; i++) {
      const node = graphData.nodes[i];
      if (node.isColtrane || node.sessionYears.length <= 1) continue;

      const nx = node.x ?? 0;
      const ny = node.y ?? 0;
      const nz = node.z ?? 0;
      const horizDist = Math.hypot(nx, nz);
      if (horizDist < 0.001) continue;

      const ux = nx / horizDist;
      const uySlope = ny / horizDist;
      const uz = nz / horizDist;
      const subRadius = Math.max(
        NODE_VISUAL_CONFIG.minSubNodeRadius,
        getNodeRadius(node) * NODE_VISUAL_CONFIG.subNodeRadiusScale,
      );
      const color = new THREE.Color(ROLE_COLORS[node.role]);

      const mainPos = new THREE.Vector3(nx, ny, nz);
      let lastPos: THREE.Vector3 | null = null;
      for (let sIdx = 1; sIdx < node.sessionYears.length; sIdx++) {
        const r = yearToRadius(node.sessionYears[sIdx]);
        const sx = ux * r;
        const sy = uySlope * r;
        const sz = uz * r;
        subNodes.push({ parentIndex: i, x: sx, y: sy, z: sz, radius: subRadius, color });
        lastPos = new THREE.Vector3(sx, sy, sz);
      }

      if (lastPos && mainPos.distanceToSquared(lastPos) > 0.0001) {
        subSpokes.push({ parentIndex: i, start: mainPos, end: lastPos, color });
      }
    }

    const subNodeCount = subNodes.length;
    const subNodeParentIndex = new Int32Array(subNodeCount);
    const subOpacityArray = new Float32Array(Math.max(1, subNodeCount)).fill(1);
    const subOpacityAttr = new THREE.InstancedBufferAttribute(subOpacityArray, 1);
    subOpacityAttr.setUsage(THREE.DynamicDrawUsage);

    const subSphereGeometry = new THREE.SphereGeometry(
      1,
      NODE_VISUAL_CONFIG.sphereWidthSegments,
      NODE_VISUAL_CONFIG.sphereHeightSegments,
    );
    subSphereGeometry.setAttribute("aOpacity", subOpacityAttr);

    const subNodeMesh = new THREE.InstancedMesh(
      subSphereGeometry,
      nodeMaterial,
      Math.max(1, subNodeCount),
    );
    subNodeMesh.count = subNodeCount;
    subNodeMesh.frustumCulled = false;
    subNodeMesh.visible = subNodeCount > 0;

    for (let j = 0; j < subNodeCount; j++) {
      const sub = subNodes[j];
      subNodeParentIndex[j] = sub.parentIndex;

      dummy.position.set(sub.x, sub.y, sub.z);
      dummy.scale.setScalar(sub.radius);
      dummy.updateMatrix();
      subNodeMesh.setMatrixAt(j, dummy.matrix);
      subNodeMesh.setColorAt(j, sub.color);
    }

    subNodeMesh.instanceMatrix.needsUpdate = true;
    if (subNodeMesh.instanceColor) {
      subNodeMesh.instanceColor.needsUpdate = true;
    }
    if (subNodeCount > 0) {
      subNodeMesh.computeBoundingSphere();
    }

    const subSpokeCount = subSpokes.length;
    const subSpokeParentIndex = new Int32Array(subSpokeCount);
    const subSpokePositions = new Float32Array(Math.max(1, subSpokeCount) * 6);
    const subSpokeColors = new Float32Array(Math.max(1, subSpokeCount) * 6);
    const subSpokeOpacities = new Float32Array(Math.max(1, subSpokeCount) * 2).fill(1);
    const subSpokesOpacityAttr = new THREE.BufferAttribute(subSpokeOpacities, 1);
    subSpokesOpacityAttr.setUsage(THREE.DynamicDrawUsage);

    for (let k = 0; k < subSpokeCount; k++) {
      const spoke = subSpokes[k];
      subSpokeParentIndex[k] = spoke.parentIndex;
      const offset = k * 6;
      subSpokePositions[offset] = spoke.start.x;
      subSpokePositions[offset + 1] = spoke.start.y;
      subSpokePositions[offset + 2] = spoke.start.z;
      subSpokePositions[offset + 3] = spoke.end.x;
      subSpokePositions[offset + 4] = spoke.end.y;
      subSpokePositions[offset + 5] = spoke.end.z;

      subSpokeColors[offset] = spoke.color.r;
      subSpokeColors[offset + 1] = spoke.color.g;
      subSpokeColors[offset + 2] = spoke.color.b;
      subSpokeColors[offset + 3] = spoke.color.r;
      subSpokeColors[offset + 4] = spoke.color.g;
      subSpokeColors[offset + 5] = spoke.color.b;
    }

    const subSpokesGeometry = new THREE.BufferGeometry();
    subSpokesGeometry.setAttribute(
      "position",
      new THREE.BufferAttribute(subSpokePositions, 3),
    );
    subSpokesGeometry.setAttribute(
      "color",
      new THREE.BufferAttribute(subSpokeColors, 3),
    );
    subSpokesGeometry.setAttribute("aOpacity", subSpokesOpacityAttr);
    subSpokesGeometry.setDrawRange(0, subSpokeCount * 2);

    const subSpokesMaterial = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uBaseOpacity: { value: NODE_VISUAL_CONFIG.subNodeSpokeOpacity },
      },
      vertexShader: /* glsl */ `
        attribute vec3 color;
        attribute float aOpacity;
        varying vec3 vColor;
        varying float vOpacity;
        void main() {
          vColor = color;
          vOpacity = aOpacity;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uBaseOpacity;
        varying vec3 vColor;
        varying float vOpacity;
        void main() {
          gl_FragColor = vec4(vColor, vOpacity * uBaseOpacity);
          #include <colorspace_fragment>
        }
      `,
    });

    const subSpokesMesh = new THREE.LineSegments(subSpokesGeometry, subSpokesMaterial);
    subSpokesMesh.frustumCulled = false;
    subSpokesMesh.visible = subSpokeCount > 0;

    scene.add(subSpokesMesh);
    scene.add(subNodeMesh);

    // Batched background links sorted by weight descending for zoom-out draw-range capping
    const sortedLinks: Array<{
      sourceIndex: number;
      targetIndex: number;
      weight: number;
    }> = [];
    for (const link of graphData.links) {
      const sourceIndex = nodeIndexById.get(getEndpointId(link.source));
      const targetIndex = nodeIndexById.get(getEndpointId(link.target));
      if (sourceIndex === undefined || targetIndex === undefined) continue;
      sortedLinks.push({ sourceIndex, targetIndex, weight: link.weight });
    }
    sortedLinks.sort((a, b) => b.weight - a.weight);

    const totalBackgroundLinkCount = sortedLinks.length;
    const linkPositions = new Float32Array(totalBackgroundLinkCount * 6);
    const linkColors = new Float32Array(totalBackgroundLinkCount * 6);
    const multiColor = new THREE.Color(LINK_VISUAL_CONFIG.multiSessionHex);
    const singleColor = new THREE.Color(LINK_VISUAL_CONFIG.singleSessionHex);

    for (let i = 0; i < totalBackgroundLinkCount; i++) {
      const { sourceIndex, targetIndex, weight } = sortedLinks[i];
      const sourceNode = graphData.nodes[sourceIndex];
      const targetNode = graphData.nodes[targetIndex];
      const offset = i * 6;

      linkPositions[offset] = sourceNode.x ?? 0;
      linkPositions[offset + 1] = sourceNode.y ?? 0;
      linkPositions[offset + 2] = sourceNode.z ?? 0;
      linkPositions[offset + 3] = targetNode.x ?? 0;
      linkPositions[offset + 4] = targetNode.y ?? 0;
      linkPositions[offset + 5] = targetNode.z ?? 0;

      const c = weight > 1 ? multiColor : singleColor;
      linkColors[offset] = c.r;
      linkColors[offset + 1] = c.g;
      linkColors[offset + 2] = c.b;
      linkColors[offset + 3] = c.r;
      linkColors[offset + 4] = c.g;
      linkColors[offset + 5] = c.b;
    }

    const linksGeometry = new THREE.BufferGeometry();
    linksGeometry.setAttribute(
      "position",
      new THREE.BufferAttribute(linkPositions, 3),
    );
    linksGeometry.setAttribute(
      "color",
      new THREE.BufferAttribute(linkColors, 3),
    );
    linksGeometry.setDrawRange(0, totalBackgroundLinkCount * 2);

    const baseLinksMaterial = createDistanceCulledLinkMaterial();
    const baseLinksMesh = new THREE.LineSegments(linksGeometry, baseLinksMaterial);
    baseLinksMesh.frustumCulled = false;
    scene.add(baseLinksMesh);

    // Selective overlay groups (active links, highlight rings, budgeted labels)
    const activeLinksGroup = new THREE.Group();
    const overlayGroup = new THREE.Group();
    const labelGroup = new THREE.Group();
    scene.add(activeLinksGroup);
    scene.add(overlayGroup);
    scene.add(labelGroup);

    const ringGeometry = new THREE.RingGeometry(1, 1.18, 24);
    const selectedRingMaterial = new THREE.MeshBasicMaterial({
      color: "#ffffff",
      side: THREE.DoubleSide,
      transparent: true,
      opacity: NODE_VISUAL_CONFIG.selectionRingOpacity,
    });
    const recordRingMaterial = new THREE.MeshBasicMaterial({
      color: "#f59e0b",
      side: THREE.DoubleSide,
      transparent: true,
      opacity: NODE_VISUAL_CONFIG.selectionRingOpacity,
    });

    const labelCache = new Map<string, SpriteText>();
    const ringPool: THREE.Mesh[] = [];

    handlesRef.current = {
      scene,
      camera,
      controls,
      nodeMesh,
      nodeMaterial,
      outlineMaterial,
      opacityAttr,
      subOpacityAttr,
      subSpokesOpacityAttr,
      subNodeParentIndex,
      subSpokeParentIndex,
      baseLinksMaterial,
      activeLinksGroup,
      overlayGroup,
      labelGroup,
      ringPool,
      selectedRingMaterial,
      recordRingMaterial,
      ringGeometry,
      labelCache,
    };

    // Raycasting for hover & click
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    let hoverRafId: number | null = null;
    let pointerDownX = 0;
    let pointerDownY = 0;
    let isCameraMoving = false;
    const prevCameraPos = camera.position.clone();
    const prevControlsTarget = controls.target.clone();

    const updateNdcFromEvent = (event: PointerEvent) => {
      const bounds = renderer.domElement.getBoundingClientRect();
      if (bounds.width <= 0 || bounds.height <= 0) return false;
      pointerNdc.x = ((event.clientX - bounds.left) / bounds.width) * 2 - 1;
      pointerNdc.y = -((event.clientY - bounds.top) / bounds.height) * 2 + 1;
      return true;
    };

    const pickNodeIndexFromNdc = (): number | null => {
      if (nodeCount === 0) return null;
      raycaster.setFromCamera(pointerNdc, camera);
      const hits = raycaster.intersectObject(nodeMesh, false);
      if (hits.length > 0 && hits[0].instanceId !== undefined) {
        return hits[0].instanceId;
      }
      if (subNodeMesh.visible) {
        const subHits = raycaster.intersectObject(subNodeMesh, false);
        if (subHits.length > 0 && subHits[0].instanceId !== undefined) {
          return subNodeParentIndex[subHits[0].instanceId] ?? null;
        }
      }
      return null;
    };

    const pickInstanceId = (event: PointerEvent): number | null => {
      if (nodeCount === 0 || !updateNdcFromEvent(event)) return null;
      return pickNodeIndexFromNdc();
    };

    const handlePointerMove = (event: PointerEvent) => {
      if (isOrbiting || isCameraMoving || event.buttons !== 0) return;
      if (!updateNdcFromEvent(event) || hoverRafId !== null) return;
      hoverRafId = requestAnimationFrame(() => {
        hoverRafId = null;
        if (nodeCount === 0 || isOrbiting || isCameraMoving) return;
        const nextId = pickNodeIndexFromNdc();

        if (nextId !== hoveredInstanceIdRef.current) {
          hoveredInstanceIdRef.current = nextId;
          const nextNode = nextId !== null ? (graphData.nodes[nextId] ?? null) : null;
          setHoveredNode(nextNode);
          container.style.cursor = nextNode ? "pointer" : "grab";
        }
      });
    };

    const handleWheel = () => {
      isCameraMoving = true;
    };

    const handlePointerDown = (event: PointerEvent) => {
      pointerDownX = event.clientX;
      pointerDownY = event.clientY;
    };

    const handlePointerUp = (event: PointerEvent) => {
      const moveDist = Math.hypot(
        event.clientX - pointerDownX,
        event.clientY - pointerDownY,
      );
      if (moveDist > CAMERA_CONFIG.clickDragThresholdPx) return;

      const hitId = pickInstanceId(event);
      const hitNode = hitId !== null ? (graphData.nodes[hitId] ?? null) : null;
      onSelectNodeRef.current?.(hitNode);
    };

    const domElement = renderer.domElement;
    domElement.addEventListener("pointermove", handlePointerMove);
    domElement.addEventListener("pointerdown", handlePointerDown);
    domElement.addEventListener("pointerup", handlePointerUp);
    domElement.addEventListener("wheel", handleWheel, { passive: true });
    container.style.cursor = "grab";

    // ResizeObserver
    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.floor(entry.contentRect.width);
        const h = Math.floor(entry.contentRect.height);
        if (w > 0 && h > 0) {
          camera.aspect = w / h;
          camera.updateProjectionMatrix();
          renderer.setSize(w, h);
        }
      }
    });
    resizeObserver.observe(container);

    // Animation loop
    let animFrameId = 0;
    const animate = () => {
      animFrameId = requestAnimationFrame(animate);

      const tween = cameraTweenRef.current;
      if (tween.active) {
        const elapsed = performance.now() - tween.startTimeMs;
        const progress = Math.min(1, elapsed / tween.durationMs);
        const eased = 1 - Math.pow(1 - progress, 3);
        camera.position.lerpVectors(tween.startPos, tween.endPos, eased);
        controls.target.lerpVectors(tween.startTarget, tween.endTarget, eased);
        if (progress >= 1) {
          tween.active = false;
        }
      }

      controls.update();

      const posDeltaSq = camera.position.distanceToSquared(prevCameraPos);
      const targetDeltaSq = controls.target.distanceToSquared(prevControlsTarget);
      isCameraMoving =
        tween.active ||
        isOrbiting ||
        posDeltaSq > CAMERA_CONFIG.motionEpsilonSq ||
        targetDeltaSq > CAMERA_CONFIG.motionEpsilonSq;
      prevCameraPos.copy(camera.position);
      prevControlsTarget.copy(controls.target);

      // Measure camera-to-target distance once per frame for link culling
      const cameraToTarget = camera.position.distanceTo(controls.target);

      // Sync focus point, distance-culling radii, zoom-out fade, and draw range
      baseLinksMaterial.uniforms.uFocusPoint.value.copy(camera.position);
      baseLinksMaterial.uniforms.uNearDistance.value = Math.max(
        LINK_VISUAL_CONFIG.cullNearDistance,
        cameraToTarget * LINK_VISUAL_CONFIG.cullNearScaleFactor,
      );
      baseLinksMaterial.uniforms.uFarDistance.value = Math.max(
        LINK_VISUAL_CONFIG.cullFarDistance,
        cameraToTarget * LINK_VISUAL_CONFIG.cullFarScaleFactor,
      );

      const linkFade =
        cameraToTarget <= LINK_VISUAL_CONFIG.zoomFadeStartDistance
          ? 1
          : cameraToTarget >= LINK_VISUAL_CONFIG.zoomFadeEndDistance
            ? 0
            : 1 -
              (cameraToTarget - LINK_VISUAL_CONFIG.zoomFadeStartDistance) /
                (LINK_VISUAL_CONFIG.zoomFadeEndDistance -
                  LINK_VISUAL_CONFIG.zoomFadeStartDistance);
      const effectiveLinkOpacity = targetBaseLinkOpacityRef.current * linkFade;
      baseLinksMaterial.uniforms.uBaseOpacity.value = effectiveLinkOpacity;
      const showBaseLinks =
        totalBackgroundLinkCount > 0 &&
        effectiveLinkOpacity > LINK_VISUAL_CONFIG.cullAlphaCutoff;
      baseLinksMesh.visible = showBaseLinks;
      if (showBaseLinks) {
        const activeLinkCount = Math.max(
          1,
          Math.floor(totalBackgroundLinkCount * linkFade),
        );
        linksGeometry.setDrawRange(0, activeLinkCount * 2);
      }

      // Billboard active highlight rings toward the camera
      for (const ring of ringPool) {
        if (ring.visible) {
          ring.quaternion.copy(camera.quaternion);
        }
      }

      renderer.render(scene, camera);
    };
    animFrameId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(animFrameId);
      if (hoverRafId !== null) {
        cancelAnimationFrame(hoverRafId);
      }
      resizeObserver.disconnect();
      controls.removeEventListener("start", handleControlsStart);
      controls.removeEventListener("end", handleControlsEnd);
      domElement.removeEventListener("pointermove", handlePointerMove);
      domElement.removeEventListener("pointerdown", handlePointerDown);
      domElement.removeEventListener("pointerup", handlePointerUp);
      domElement.removeEventListener("wheel", handleWheel);
      controls.dispose();

      // Detach labelGroup before traversing scene, then dispose cached SpriteTexts once
      labelGroup.clear();
      for (const sprite of labelCache.values()) {
        const spriteMat = sprite.material as THREE.SpriteMaterial;
        spriteMat.map?.dispose();
        spriteMat.dispose();
      }
      labelCache.clear();

      disposeObjectTree(scene);
      renderer.dispose();
      if (domElement.parentNode === container) {
        container.removeChild(domElement);
      }
      handlesRef.current = null;
      hoveredInstanceIdRef.current = null;
    };
  }, [graphData, nodeIndexById]);

  // Imperative selection & activeRecord updates (zero scene rebuild)
  useEffect(() => {
    const handles = handlesRef.current;
    if (!handles) return;

    const {
      camera,
      controls,
      nodeMaterial,
      outlineMaterial,
      opacityAttr,
      subOpacityAttr,
      subSpokesOpacityAttr,
      subNodeParentIndex,
      subSpokeParentIndex,
      activeLinksGroup,
      overlayGroup,
      labelGroup,
      ringPool,
      selectedRingMaterial,
      recordRingMaterial,
      ringGeometry,
      labelCache,
    } = handles;

    const hasFilter = roleFilter !== "All";
    const hasFocus = Boolean(selectedNodeId || activeRecordMemberSet);
    const isDimmingActive = hasFocus || hasFilter;

    const connectedToSelectedSet = selectedNodeId
      ? (() => {
          const connected = new Set<string>([selectedNodeId]);
          for (const link of graphData.links) {
            const sourceId = getEndpointId(link.source);
            const targetId = getEndpointId(link.target);
            if (sourceId === selectedNodeId) connected.add(targetId);
            if (targetId === selectedNodeId) connected.add(sourceId);
          }
          return connected;
        })()
      : null;

    // 1. Update per-instance opacity buffer (< 0.1ms for 5,000+ nodes)
    const opacityArray = opacityAttr.array as Float32Array;
    for (let i = 0; i < graphData.nodes.length; i++) {
      const node = graphData.nodes[i];
      const isSelected = selectedNodeId === node.id;
      const inActiveRecord = activeRecordMemberSet?.has(node.id) ?? false;
      const isConnected = connectedToSelectedSet?.has(node.id) ?? false;
      const matchesFilter = !hasFilter || node.role === roleFilter;

      let isBright: boolean;
      if (!hasFocus && !hasFilter) {
        isBright = true;
      } else if (hasFocus && !hasFilter) {
        isBright = activeRecordMemberSet
          ? inActiveRecord || isSelected
          : isConnected;
      } else if (!hasFocus && hasFilter) {
        isBright = node.isColtrane || matchesFilter;
      } else {
        isBright =
          isSelected ||
          inActiveRecord ||
          node.isColtrane ||
          (isConnected && matchesFilter);
      }

      opacityArray[i] = isBright ? 1 : NODE_VISUAL_CONFIG.dimmedOpacity;
    }
    opacityAttr.needsUpdate = true;

    const subOpacityArray = subOpacityAttr.array as Float32Array;
    for (let j = 0; j < subNodeParentIndex.length; j++) {
      subOpacityArray[j] = opacityArray[subNodeParentIndex[j]];
    }
    subOpacityAttr.needsUpdate = true;

    const subSpokeOpacityArray = subSpokesOpacityAttr.array as Float32Array;
    for (let k = 0; k < subSpokeParentIndex.length; k++) {
      const op = opacityArray[subSpokeParentIndex[k]];
      subSpokeOpacityArray[k * 2] = op;
      subSpokeOpacityArray[k * 2 + 1] = op;
    }
    subSpokesOpacityAttr.needsUpdate = true;

    // Toggle transparency only when dimming is active so opaque mode keeps early-Z culling
    if (nodeMaterial.transparent !== isDimmingActive) {
      nodeMaterial.transparent = isDimmingActive;
      nodeMaterial.depthWrite = !isDimmingActive;
      nodeMaterial.needsUpdate = true;
    }
    if (outlineMaterial.transparent !== isDimmingActive) {
      outlineMaterial.transparent = isDimmingActive;
      outlineMaterial.depthWrite = !isDimmingActive;
      outlineMaterial.needsUpdate = true;
    }

    // 2. Dim background links via target opacity (zoom-out fade is applied in animate)
    targetBaseLinkOpacityRef.current = hasFocus
      ? LINK_VISUAL_CONFIG.backgroundDimmedOpacity
      : hasFilter
        ? LINK_VISUAL_CONFIG.backgroundFilterDimmedOpacity
        : LINK_VISUAL_CONFIG.backgroundDefaultOpacity;

    // 3. Rebuild only active/highlighted links (typically 5–50 links)
    disposeObjectTree(activeLinksGroup);
    activeLinksGroup.clear();

    if (hasFocus) {
      const activeMaterial = new THREE.MeshBasicMaterial({
        color: LINK_VISUAL_CONFIG.activeLinkColor,
        transparent: true,
        opacity: LINK_VISUAL_CONFIG.activeLinkOpacity,
        depthWrite: false,
      });

      for (const link of graphData.links) {
        const sourceId = getEndpointId(link.source);
        const targetId = getEndpointId(link.target);
        const isHighlighted = activeRecordMemberSet
          ? activeRecordMemberSet.has(sourceId) &&
            activeRecordMemberSet.has(targetId)
          : selectedNodeId
            ? sourceId === selectedNodeId || targetId === selectedNodeId
            : false;

        if (!isHighlighted) continue;

        const sourceIndex = nodeIndexById.get(sourceId);
        const targetIndex = nodeIndexById.get(targetId);
        if (sourceIndex === undefined || targetIndex === undefined) continue;

        const sourceNode = graphData.nodes[sourceIndex];
        const targetNode = graphData.nodes[targetIndex];
        const reverseForSelected =
          Boolean(selectedNodeId) &&
          !activeRecordMemberSet &&
          targetId === selectedNodeId;
        const fromNode = reverseForSelected ? targetNode : sourceNode;
        const toNode = reverseForSelected ? sourceNode : targetNode;

        const start = new THREE.Vector3(
          fromNode.x ?? 0,
          fromNode.y ?? 0,
          fromNode.z ?? 0,
        );
        const end = new THREE.Vector3(
          toNode.x ?? 0,
          toNode.y ?? 0,
          toNode.z ?? 0,
        );
        if (start.distanceToSquared(end) < 0.0001) continue;

        const tubeRadius = Math.min(
          LINK_VISUAL_CONFIG.activeTubeMaxRadius,
          LINK_VISUAL_CONFIG.activeTubeMinRadius +
            link.weight * LINK_VISUAL_CONFIG.activeTubeRadiusScale,
        );
        const tubeGeo = createTaperedTubeGeometry({
          start,
          end,
          startRadius: tubeRadius,
          endRadius: activeRecordMemberSet
            ? tubeRadius
            : tubeRadius * LINK_VISUAL_CONFIG.activeTubeEndpointTaperScale,
          waistRadius: activeRecordMemberSet
            ? tubeRadius * LINK_VISUAL_CONFIG.activeTubeWaistTaperScale
            : undefined,
          tubularSegments: LINK_VISUAL_CONFIG.activeTubeTubularSegments,
          radialSegments: LINK_VISUAL_CONFIG.activeTubeRadialSegments,
        });
        activeLinksGroup.add(new THREE.Mesh(tubeGeo, activeMaterial));
      }
    }

    // 4. Update pooled highlight rings
    for (let i = 0; i < ringPool.length; i++) {
      ringPool[i].visible = false;
    }

    const highlightNodes: Array<{ node: MusicianNode; isSelected: boolean }> = [];
    if (selectedNodeId) {
      const idx = nodeIndexById.get(selectedNodeId);
      if (idx !== undefined) {
        highlightNodes.push({ node: graphData.nodes[idx], isSelected: true });
      }
    } else if (activeRecordMemberSet) {
      for (const id of activeRecordMemberSet) {
        const idx = nodeIndexById.get(id);
        if (idx !== undefined) {
          highlightNodes.push({ node: graphData.nodes[idx], isSelected: false });
        }
      }
    }

    highlightNodes.forEach(({ node, isSelected }, poolIdx) => {
      let ring = ringPool[poolIdx];
      if (!ring) {
        ring = new THREE.Mesh(
          ringGeometry,
          isSelected ? selectedRingMaterial : recordRingMaterial,
        );
        ringPool.push(ring);
        overlayGroup.add(ring);
      } else {
        ring.material = isSelected ? selectedRingMaterial : recordRingMaterial;
      }

      const radius = getNodeRadius(node);
      ring.position.set(node.x ?? 0, node.y ?? 0, node.z ?? 0);
      ring.scale.setScalar(radius + NODE_VISUAL_CONFIG.selectionRingOuterOffset);
      ring.visible = true;
    });

    // 5. Update budgeted SpriteText labels (strictly <= 40 active labels)
    labelGroup.clear();
    const activeLabelNodes: MusicianNode[] = [];
    const addedIds = new Set<string>();

    const pushLabelNode = (node: MusicianNode) => {
      if (
        addedIds.has(node.id) ||
        activeLabelNodes.length >= NODE_VISUAL_CONFIG.maxActiveLabels
      ) {
        return;
      }
      addedIds.add(node.id);
      activeLabelNodes.push(node);
    };

    if (selectedNodeId) {
      const idx = nodeIndexById.get(selectedNodeId);
      if (idx !== undefined) {
        pushLabelNode(graphData.nodes[idx]);
      }
    } else if (activeRecordMemberSet) {
      const recordNodes = Array.from(activeRecordMemberSet)
        .map((id) => {
          const idx = nodeIndexById.get(id);
          return idx !== undefined ? graphData.nodes[idx] : undefined;
        })
        .filter((n): n is MusicianNode => Boolean(n))
        .sort((a, b) => b.sessionCount - a.sessionCount);
      for (const node of recordNodes) {
        pushLabelNode(node);
      }
    } else {
      for (const node of highFrequencyNodes) {
        if (!hasFilter || node.isColtrane || node.role === roleFilter) {
          pushLabelNode(node);
        }
      }
    }

    for (const node of activeLabelNodes) {
      const isSelected = selectedNodeId === node.id;
      const inActiveRecord = activeRecordMemberSet?.has(node.id) ?? false;
      const isHighFreq =
        node.isColtrane ||
        node.sessionCount >= NODE_VISUAL_CONFIG.highFrequencySessionThreshold;

      let label = labelCache.get(node.id);
      if (!label) {
        label = new SpriteText(node.name);
        label.fontFace = NODE_VISUAL_CONFIG.fontFace;
        label.padding = 1.8;
        label.borderRadius = 2.5;
        labelCache.set(node.id, label);
      }

      label.color =
        isSelected || inActiveRecord || node.isColtrane ? "#f8fafc" : "#e2e8f0";
      label.textHeight = node.isColtrane
        ? 5.2
        : isHighFreq
          ? 4.0
          : inActiveRecord
            ? 3.6
            : 3.2;
      label.fontWeight = isHighFreq || isSelected ? "700" : "600";
      label.backgroundColor = inActiveRecord
        ? "rgba(180, 83, 9, 0.88)"
        : "rgba(2, 6, 23, 0.88)";

      const radius = getNodeRadius(node);
      label.position.set(node.x ?? 0, (node.y ?? 0) + radius + 6, node.z ?? 0);
      label.renderOrder = NODE_VISUAL_CONFIG.labelRenderOrder;
      const spriteMaterial = label.material as THREE.SpriteMaterial;
      spriteMaterial.depthTest = false;
      spriteMaterial.depthWrite = false;
      labelGroup.add(label);
    }

    // 6. Smooth camera tween to selected node (+ connected neighbors) or activeRecord centroid
    if (selectedNodeId && connectedToSelectedSet) {
      const members = Array.from(connectedToSelectedSet)
        .map((id) => {
          const idx = nodeIndexById.get(id);
          return idx !== undefined ? graphData.nodes[idx] : undefined;
        })
        .filter((n): n is MusicianNode => Boolean(n));

      if (members.length > 0) {
        const { endPos, endTarget } = computeFramingPose(
          members,
          CAMERA_CONFIG.selectedNodeDistance,
          CAMERA_CONFIG.maxSelectedViewDistance,
          CAMERA_CONFIG.selectedNodeElevationY,
          camera.aspect,
        );

        cameraTweenRef.current = {
          active: true,
          startTimeMs: performance.now(),
          durationMs: CAMERA_CONFIG.selectedNodeTransitionMs,
          startPos: camera.position.clone(),
          endPos,
          startTarget: controls.target.clone(),
          endTarget,
        };
      }
    } else if (activeRecordMemberSet && activeRecordMemberSet.size > 0) {
      const members = Array.from(activeRecordMemberSet)
        .map((id) => {
          const idx = nodeIndexById.get(id);
          return idx !== undefined ? graphData.nodes[idx] : undefined;
        })
        .filter((n): n is MusicianNode => Boolean(n));

      if (members.length > 0) {
        const { endPos, endTarget } = computeFramingPose(
          members,
          CAMERA_CONFIG.minClumpViewDistance,
          Number.POSITIVE_INFINITY,
          CAMERA_CONFIG.clumpElevationOffsetY,
          camera.aspect,
        );

        cameraTweenRef.current = {
          active: true,
          startTimeMs: performance.now(),
          durationMs: CAMERA_CONFIG.clumpTransitionMs,
          startPos: camera.position.clone(),
          endPos,
          startTarget: controls.target.clone(),
          endTarget,
        };
      }
    }
  }, [
    selectedNodeId,
    activeRecordMemberSet,
    roleFilter,
    graphData,
    nodeIndexById,
    highFrequencyNodes,
  ]);

  const tweenCameraTo = (
    endPos: THREE.Vector3,
    endTarget: THREE.Vector3,
    durationMs: number = CAMERA_CONFIG.controlTweenMs,
  ) => {
    const handles = handlesRef.current;
    if (!handles) return;
    cameraTweenRef.current = {
      active: true,
      startTimeMs: performance.now(),
      durationMs,
      startPos: handles.camera.position.clone(),
      endPos,
      startTarget: handles.controls.target.clone(),
      endTarget,
    };
  };

  const handleZoomByFactor = (factor: number) => {
    const handles = handlesRef.current;
    if (!handles) return;
    const offset = handles.camera.position
      .clone()
      .sub(handles.controls.target);
    const currentDistance = offset.length() || CAMERA_CONFIG.initialZ;
    const nextDistance = Math.max(
      CAMERA_CONFIG.minZoomDistance,
      Math.min(CAMERA_CONFIG.maxZoomDistance, currentDistance * factor),
    );
    offset.normalize().multiplyScalar(nextDistance);
    tweenCameraTo(
      handles.controls.target.clone().add(offset),
      handles.controls.target.clone(),
    );
  };

  const handleRecenterView = () => {
    tweenCameraTo(
      new THREE.Vector3(
        CAMERA_CONFIG.initialX,
        CAMERA_CONFIG.initialY,
        CAMERA_CONFIG.initialZ,
      ),
      new THREE.Vector3(0, 0, 0),
    );
  };

  const handleTopDownView = () => {
    tweenCameraTo(
      new THREE.Vector3(
        0,
        CAMERA_CONFIG.topDownHeight,
        CAMERA_CONFIG.topDownOffsetZ,
      ),
      new THREE.Vector3(0, 0, 0),
    );
  };

  const handleSideProfileView = () => {
    tweenCameraTo(
      new THREE.Vector3(
        0,
        CAMERA_CONFIG.sideViewHeight,
        CAMERA_CONFIG.sideViewDistance,
      ),
      new THREE.Vector3(0, 0, 0),
    );
  };

  const handleDiagonalView = () => {
    tweenCameraTo(
      new THREE.Vector3(
        CAMERA_CONFIG.diagonalViewX,
        CAMERA_CONFIG.diagonalViewY,
        CAMERA_CONFIG.diagonalViewZ,
      ),
      new THREE.Vector3(0, 0, 0),
    );
  };

  const handleCenterCloseupView = () => {
    tweenCameraTo(
      new THREE.Vector3(
        0,
        CAMERA_CONFIG.centerCloseupY,
        CAMERA_CONFIG.centerCloseupZ,
      ),
      new THREE.Vector3(0, 0, 0),
    );
  };

  return (
    <div
      ref={containerRef}
      className="relative w-full h-full overflow-hidden bg-slate-950"
    >
      {hoveredNode ? (
        <div className="pointer-events-none absolute bottom-4 left-3 right-16 md:left-1/2 md:right-auto md:-translate-x-1/2 z-20 rounded-lg border border-slate-700/80 bg-slate-900/90 px-3.5 py-2.5 text-sm text-slate-100 shadow-lg backdrop-blur">
          <div className="font-semibold">{hoveredNode.name}</div>
          <div className="text-slate-300">
            {hoveredNode.role} &middot; {hoveredNode.sessionCount}{" "}
            {hoveredNode.sessionCount === 1 ? "session" : "sessions"}
            {hoveredNode.earliestYear
              ? ` · from ${hoveredNode.earliestYear}`
              : ""}
          </div>
        </div>
      ) : null}

      {/* Lower-Right Graph Camera Controls */}
      <div className="pointer-events-auto absolute bottom-4 right-3 z-20 flex flex-col items-end gap-1.5">
        {controlsOpen ? (
          <div className="flex flex-col rounded-xl border border-slate-800/80 bg-slate-900/85 p-1 backdrop-blur-md shadow-xl">
            <button
              type="button"
              onClick={() => handleZoomByFactor(CAMERA_CONFIG.zoomStepFactor)}
              className="flex h-10 w-10 sm:h-9 sm:w-9 items-center justify-center rounded-lg text-slate-300 hover:bg-slate-800 hover:text-white transition-colors"
              aria-label="Zoom in"
              title="Zoom in"
            >
              <Plus className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() =>
                handleZoomByFactor(1 / CAMERA_CONFIG.zoomStepFactor)
              }
              className="flex h-10 w-10 sm:h-9 sm:w-9 items-center justify-center rounded-lg text-slate-300 hover:bg-slate-800 hover:text-white transition-colors"
              aria-label="Zoom out"
              title="Zoom out"
            >
              <Minus className="h-4 w-4" />
            </button>
            <div className="my-0.5 h-px bg-slate-800" />
            <button
              type="button"
              onClick={handleRecenterView}
              className="flex h-10 w-10 sm:h-9 sm:w-9 items-center justify-center rounded-lg text-slate-300 hover:bg-slate-800 hover:text-amber-400 transition-colors"
              aria-label="Default overview"
              title="Default overview"
            >
              <RotateCcw className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={handleTopDownView}
              className="flex h-10 w-10 sm:h-9 sm:w-9 items-center justify-center rounded-lg text-slate-300 hover:bg-slate-800 hover:text-amber-400 transition-colors"
              aria-label="Top-down view"
              title="Top-down chronological view"
            >
              <Compass className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={handleSideProfileView}
              className="flex h-10 w-10 sm:h-9 sm:w-9 items-center justify-center rounded-lg text-slate-300 hover:bg-slate-800 hover:text-amber-400 transition-colors"
              aria-label="Side profile view"
              title="Side profile view"
            >
              <Eye className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={handleDiagonalView}
              className="flex h-10 w-10 sm:h-9 sm:w-9 items-center justify-center rounded-lg text-slate-300 hover:bg-slate-800 hover:text-amber-400 transition-colors"
              aria-label="Diagonal 3D view"
              title="Diagonal 3D view"
            >
              <Box className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={handleCenterCloseupView}
              className="flex h-10 w-10 sm:h-9 sm:w-9 items-center justify-center rounded-lg text-slate-300 hover:bg-slate-800 hover:text-amber-400 transition-colors"
              aria-label="Center Coltrane close-up"
              title="Focus on John Coltrane"
            >
              <Crosshair className="h-4 w-4" />
            </button>
            <div className="my-0.5 h-px bg-slate-800" />
            <button
              type="button"
              onClick={() => setControlsOpen(false)}
              className="flex h-8 w-10 sm:w-9 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-800 hover:text-white transition-colors"
              aria-label="Collapse graph controls"
              title="Collapse controls"
            >
              <ChevronDown className="h-4 w-4" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setControlsOpen(true)}
            className="flex h-10 w-10 sm:h-9 sm:w-9 items-center justify-center rounded-xl border border-slate-800/80 bg-slate-900/85 text-slate-300 hover:bg-slate-800 hover:text-white backdrop-blur-md shadow-xl transition-colors"
            aria-label="Expand graph controls"
            title="Show graph controls"
          >
            <ChevronUp className="h-4 w-4" />
          </button>
        )}
      </div>
    </div>
  );
}
