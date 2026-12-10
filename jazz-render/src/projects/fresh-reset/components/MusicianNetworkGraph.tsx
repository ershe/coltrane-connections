import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import SpriteText from "three-spritetext";
import {
  CAMERA_CONFIG,
  GRAPH_LAYOUT_CONFIG,
  GRAPH_LOD_CONFIG,
  LINK_VISUAL_CONFIG,
  NODE_VISUAL_CONFIG,
  ROLE_COLORS,
} from "../constants/networkGraph";
import type {
  MusicianGraphData,
  MusicianNode,
  RecordClump,
} from "../types/network";

function yearToRadius(year: number | null): number {
  const { minYear, maxYear, innerRadius, yearStep } = GRAPH_LAYOUT_CONFIG;
  if (year === null) {
    return innerRadius + (maxYear - minYear) * 0.5 * yearStep;
  }
  const clamped = Math.max(minYear, Math.min(maxYear, year));
  return innerRadius + (clamped - minYear) * yearStep;
}

function getNodeRadius(node: MusicianNode): number {
  if (node.isColtrane) {
    return NODE_VISUAL_CONFIG.coltraneRadius;
  }
  return Math.min(
    NODE_VISUAL_CONFIG.maxCollaboratorRadius,
    NODE_VISUAL_CONFIG.baseCollaboratorRadius +
      Math.sqrt(node.sessionCount) * NODE_VISUAL_CONFIG.sessionRadiusScale,
  );
}

function getEndpointId(endpoint: string | MusicianNode): string {
  return typeof endpoint === "string" ? endpoint : endpoint.id;
}

/**
 * Injects per-instance `aOpacity` attribute support into MeshBasicMaterial
 * so all nodes can dim individually in a single instanced draw call.
 */
function createInstancedOpacityMaterial(
  params: THREE.MeshBasicMaterialParameters,
): THREE.MeshBasicMaterial {
  const material = new THREE.MeshBasicMaterial(params);
  material.customProgramCacheKey = () => "instanced-opacity-v1";
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        "#include <common>\nattribute float aOpacity;\nvarying float vInstanceOpacity;",
      )
      .replace(
        "#include <begin_vertex>",
        "vInstanceOpacity = aOpacity;\n#include <begin_vertex>",
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        "#include <common>\nvarying float vInstanceOpacity;",
      )
      .replace(
        "#include <color_fragment>",
        "#include <color_fragment>\ndiffuseColor.a *= vInstanceOpacity;",
      );
  };
  return material;
}

/**
 * Creates a circular, antialiased point-sprite shader material for zoomed-out LOD
 * that shares node positions, role colors, radii, and per-node opacity.
 */
function createPointCloudMaterial(
  initialPointScale: number,
  initialPixelRatio: number,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthTest: true,
    depthWrite: false,
    uniforms: {
      uPointScale: { value: initialPointScale },
      uMinPointSize: { value: GRAPH_LOD_CONFIG.minPointSizePx },
      uMaxPointSize: { value: GRAPH_LOD_CONFIG.maxPointSizePx },
      uPixelRatio: { value: initialPixelRatio },
    },
    vertexShader: /* glsl */ `
      uniform float uPointScale;
      uniform float uMinPointSize;
      uniform float uMaxPointSize;
      uniform float uPixelRatio;

      attribute vec3 aColor;
      attribute float aRadius;
      attribute float aOpacity;

      varying vec3 vColor;
      varying float vOpacity;

      void main() {
        vColor = aColor;
        vOpacity = aOpacity;

        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        float viewDist = max(-mvPosition.z, 1.0);
        float projectedDiameter = (aRadius * uPointScale) / viewDist;
        gl_PointSize = clamp(
          projectedDiameter,
          uMinPointSize * uPixelRatio,
          uMaxPointSize * uPixelRatio
        );
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vColor;
      varying float vOpacity;

      void main() {
        vec2 centered = gl_PointCoord - vec2(0.5);
        float dist = length(centered);
        if (dist > 0.5) {
          discard;
        }
        float edgeWidth = max(fwidth(dist), ${GRAPH_LOD_CONFIG.pointEdgeMinWidth.toFixed(2)});
        float alpha = (1.0 - smoothstep(0.5 - edgeWidth, 0.5, dist)) * vOpacity;
        if (alpha <= ${GRAPH_LOD_CONFIG.pointAlphaCutoff.toFixed(2)}) {
          discard;
        }
        gl_FragColor = vec4(vColor, alpha);
      }
    `,
  });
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

interface MusicianNetworkGraphProps {
  readonly graphData: MusicianGraphData;
  readonly selectedNodeId?: string | null;
  readonly activeRecord?: RecordClump | null;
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
  readonly pointsOpacityAttr: THREE.BufferAttribute;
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
    container.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = CAMERA_CONFIG.dampingFactor;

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

    // Instanced nodes, dark outline spheres, and zoomed-out point cloud LOD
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
    const nodeMaterial = createInstancedOpacityMaterial({
      transparent: false,
      depthWrite: true,
    });
    const outlineMaterial = createInstancedOpacityMaterial({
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

    const pointPositions = new Float32Array(Math.max(1, nodeCount) * 3);
    const pointColors = new Float32Array(Math.max(1, nodeCount) * 3);
    const pointRadii = new Float32Array(Math.max(1, nodeCount));
    const pointsOpacityAttr = new THREE.BufferAttribute(opacityArray, 1);
    pointsOpacityAttr.setUsage(THREE.DynamicDrawUsage);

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

      instanceColor.set(ROLE_COLORS[node.role]);
      nodeMesh.setColorAt(i, instanceColor);

      const pIdx = i * 3;
      pointPositions[pIdx] = x;
      pointPositions[pIdx + 1] = y;
      pointPositions[pIdx + 2] = z;

      pointColors[pIdx] = instanceColor.r;
      pointColors[pIdx + 1] = instanceColor.g;
      pointColors[pIdx + 2] = instanceColor.b;

      pointRadii[i] = radius;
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

    const pointsGeometry = new THREE.BufferGeometry();
    pointsGeometry.setAttribute(
      "position",
      new THREE.BufferAttribute(pointPositions, 3),
    );
    pointsGeometry.setAttribute(
      "aColor",
      new THREE.BufferAttribute(pointColors, 3),
    );
    pointsGeometry.setAttribute(
      "aRadius",
      new THREE.BufferAttribute(pointRadii, 1),
    );
    pointsGeometry.setAttribute("aOpacity", pointsOpacityAttr);
    if (nodeCount > 0) {
      pointsGeometry.setDrawRange(0, nodeCount);
      pointsGeometry.computeBoundingSphere();
    } else {
      pointsGeometry.setDrawRange(0, 0);
    }

    const halfFovTan = Math.tan(
      THREE.MathUtils.degToRad(CAMERA_CONFIG.fov * 0.5),
    );
    const computePointScale = (viewportHeightCssPx: number): number =>
      (viewportHeightCssPx * renderer.getPixelRatio()) / halfFovTan;

    const pointsMaterial = createPointCloudMaterial(
      computePointScale(initialHeight),
      renderer.getPixelRatio(),
    );
    const pointsMesh = new THREE.Points(pointsGeometry, pointsMaterial);
    pointsMesh.frustumCulled = false;
    pointsMesh.visible = false;

    scene.add(outlineMesh);
    scene.add(nodeMesh);
    scene.add(pointsMesh);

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
      pointsOpacityAttr,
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
      if (pointsMesh.visible) {
        const cameraToTarget = camera.position.distanceTo(controls.target);
        raycaster.params.Points.threshold = Math.max(
          GRAPH_LOD_CONFIG.minPointPickThreshold,
          cameraToTarget * GRAPH_LOD_CONFIG.pointPickThresholdScale,
        );
        const hits = raycaster.intersectObject(pointsMesh, false);
        if (hits.length > 0 && hits[0].index !== undefined) {
          return hits[0].index;
        }
        return null;
      }
      const hits = raycaster.intersectObject(nodeMesh, false);
      if (hits.length > 0 && hits[0].instanceId !== undefined) {
        return hits[0].instanceId;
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
          pointsMaterial.uniforms.uPointScale.value = computePointScale(h);
          pointsMaterial.uniforms.uPixelRatio.value = renderer.getPixelRatio();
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

      // Measure camera-to-target distance once per frame for LOD & link culling
      const cameraToTarget = camera.position.distanceTo(controls.target);
      const usePointLod =
        cameraToTarget >= GRAPH_LOD_CONFIG.pointCloudDistanceThreshold;
      nodeMesh.visible = !usePointLod;
      pointsMesh.visible = usePointLod;
      outlineMesh.visible =
        !usePointLod &&
        cameraToTarget < GRAPH_LOD_CONFIG.outlineHideDistanceThreshold;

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
      pointsOpacityAttr,
      activeLinksGroup,
      overlayGroup,
      labelGroup,
      ringPool,
      selectedRingMaterial,
      recordRingMaterial,
      ringGeometry,
      labelCache,
    } = handles;

    const hasFocus = Boolean(selectedNodeId || activeRecordMemberSet);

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

      const isDimmed = Boolean(
        (activeRecordMemberSet && !inActiveRecord && !isSelected) ||
          (connectedToSelectedSet && !isConnected),
      );
      opacityArray[i] = isDimmed ? NODE_VISUAL_CONFIG.dimmedOpacity : 1;
    }
    opacityAttr.needsUpdate = true;
    pointsOpacityAttr.needsUpdate = true;

    // Toggle transparency only when dimming is active so opaque mode keeps early-Z culling
    if (nodeMaterial.transparent !== hasFocus) {
      nodeMaterial.transparent = hasFocus;
      nodeMaterial.depthWrite = !hasFocus;
      nodeMaterial.needsUpdate = true;
    }
    if (outlineMaterial.transparent !== hasFocus) {
      outlineMaterial.transparent = hasFocus;
      outlineMaterial.depthWrite = !hasFocus;
      outlineMaterial.needsUpdate = true;
    }

    // 2. Dim background links via target opacity (zoom-out fade is applied in animate)
    targetBaseLinkOpacityRef.current = hasFocus
      ? LINK_VISUAL_CONFIG.backgroundDimmedOpacity
      : LINK_VISUAL_CONFIG.backgroundDefaultOpacity;

    // 3. Rebuild only active/highlighted links (typically 5–50 links)
    disposeObjectTree(activeLinksGroup);
    activeLinksGroup.clear();

    if (hasFocus) {
      const activeMaterial = new THREE.MeshBasicMaterial({
        color: LINK_VISUAL_CONFIG.activeLinkColor,
        transparent: true,
        opacity: LINK_VISUAL_CONFIG.activeLinkOpacity,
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
        const start = new THREE.Vector3(
          sourceNode.x ?? 0,
          sourceNode.y ?? 0,
          sourceNode.z ?? 0,
        );
        const end = new THREE.Vector3(
          targetNode.x ?? 0,
          targetNode.y ?? 0,
          targetNode.z ?? 0,
        );
        if (start.distanceToSquared(end) < 0.0001) continue;

        const curve = new THREE.LineCurve3(start, end);
        const tubeRadius = Math.min(
          LINK_VISUAL_CONFIG.activeTubeMaxRadius,
          LINK_VISUAL_CONFIG.activeTubeMinRadius +
            link.weight * LINK_VISUAL_CONFIG.activeTubeRadiusScale,
        );
        const tubeGeo = new THREE.TubeGeometry(
          curve,
          1,
          tubeRadius,
          LINK_VISUAL_CONFIG.activeTubeRadialSegments,
          false,
        );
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
        pushLabelNode(node);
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
      labelGroup.add(label);
    }

    // 6. Smooth camera tween to selected node or activeRecord centroid
    if (selectedNodeId) {
      const idx = nodeIndexById.get(selectedNodeId);
      if (idx !== undefined) {
        const node = graphData.nodes[idx];
        const x = node.x ?? 0;
        const y = node.y ?? 0;
        const z = node.z ?? 0;
        const distRatio =
          1 + CAMERA_CONFIG.selectedNodeDistance / Math.hypot(x, y, z || 1);

        cameraTweenRef.current = {
          active: true,
          startTimeMs: performance.now(),
          durationMs: CAMERA_CONFIG.selectedNodeTransitionMs,
          startPos: camera.position.clone(),
          endPos: new THREE.Vector3(
            x * distRatio,
            y * distRatio + CAMERA_CONFIG.selectedNodeElevationY,
            z * distRatio,
          ),
          startTarget: controls.target.clone(),
          endTarget: new THREE.Vector3(x, y, z),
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

        const viewDistance = Math.max(
          CAMERA_CONFIG.minClumpViewDistance,
          maxRadius * CAMERA_CONFIG.clumpViewDistanceScale,
        );
        const length = Math.hypot(cx, cy, cz) || 1;

        cameraTweenRef.current = {
          active: true,
          startTimeMs: performance.now(),
          durationMs: CAMERA_CONFIG.clumpTransitionMs,
          startPos: camera.position.clone(),
          endPos: new THREE.Vector3(
            cx + (cx / length) * viewDistance,
            cy +
              (cy / length) * viewDistance * CAMERA_CONFIG.clumpElevationScaleY +
              CAMERA_CONFIG.clumpElevationOffsetY,
            cz + (cz / length) * viewDistance,
          ),
          startTarget: controls.target.clone(),
          endTarget: new THREE.Vector3(cx, cy, cz),
        };
      }
    }
  }, [
    selectedNodeId,
    activeRecordMemberSet,
    graphData,
    nodeIndexById,
    highFrequencyNodes,
  ]);

  return (
    <div
      ref={containerRef}
      className="relative w-full h-full overflow-hidden bg-slate-950"
    >
      {hoveredNode ? (
        <div className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 z-20 rounded-lg border border-slate-700/80 bg-slate-900/90 px-3 py-2 text-xs text-slate-100 shadow-lg backdrop-blur">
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
    </div>
  );
}
