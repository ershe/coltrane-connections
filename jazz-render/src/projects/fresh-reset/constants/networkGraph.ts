import type { MusicianRole } from "../types/network";

export const ROLE_COLORS: Readonly<Record<MusicianRole, string>> = {
  Saxophone: "#F59E0B",
  Trumpet: "#EF4444",
  Trombone: "#EF4444",
  Piano: "#0EA5E9",
  Bass: "#10B981",
  Drums: "#A855F7",
  Other: "#F8FAFC",
} as const;

export const NETWORK_DATA_CONFIG = {
  coltraneCanonicalName: "john coltrane",
  minSessionYear: 1946,
  maxSessionYear: 1967,
  minMusiciansPerRecordClump: 2,
  unknownYearSortFallback: 9999,
} as const;

export const GRAPH_LAYOUT_CONFIG = {
  minYear: 1949,
  maxYear: 1967,
  innerRadius: 55,
  yearStep: 20,
  guideYears: [1950, 1954, 1958, 1961, 1964, 1967] as readonly number[],
  chargeStrength: -140,
  minLinkDistance: 28,
  baseLinkDistance: 115,
  maxWeightForLinkDistance: 10,
  linkDistanceWeightFactor: 8,
  radialForceFactor: 0.22,
  verticalFlattenFactor: 0.08,
  collisionPadding: 14,
  collisionPushFactor: 0.35,
  minCollisionDistance: 0.01,
  cooldownTicks: 140,
} as const;

export const NODE_VISUAL_CONFIG = {
  coltraneRadius: 11,
  maxCollaboratorRadius: 9.5,
  baseCollaboratorRadius: 3.8,
  sessionRadiusScale: 0.95,
  borderRadiusOffset: 0.75,
  hitTargetRadiusMultiplier: 1.75,
  selectionRingInnerOffset: 1.6,
  selectionRingOuterOffset: 2.8,
  highFrequencySessionThreshold: 12,
  maxActiveLabels: 40,
  maxHighFrequencyLabels: 22,
  sphereWidthSegments: 8,
  sphereHeightSegments: 6,
  outlineScaleMultiplier: 1.12,
  dimmedOpacity: 0.2,
  borderOpacity: 0.95,
  selectionRingOpacity: 0.95,
  backgroundColor: "#020617",
  guideRingColor: "#334155",
  guideRingOpacity: 0.35,
  guideRingSegments: 96,
  guideLabelColor: "#64748b",
  guideLabelHeight: 4.5,
  guideLabelPadding: 1.2,
  guideLabelOffsetY: 2,
  fontFace: "JetBrains Mono Variable, monospace",
} as const;

export const GRAPH_LOD_CONFIG = {
  /** Camera-to-target distance at or above which instanced spheres switch to point sprites. */
  pointCloudDistanceThreshold: 450,
  /** Camera-to-target distance at or above which instanced outline spheres are hidden. */
  outlineHideDistanceThreshold: 300,
  /** Minimum point sprite size in CSS pixels so distant nodes remain visible. */
  minPointSizePx: 2.0,
  /** Maximum point sprite size in CSS pixels to prevent oversized sprites near the LOD threshold. */
  maxPointSizePx: 48.0,
  /** Alpha cutoff below which point sprite edge fragments are discarded. */
  pointAlphaCutoff: 0.01,
  /** Minimum edge antialiasing width in point-coord space. */
  pointEdgeMinWidth: 0.04,
  /** Minimum raycaster threshold (world units) when picking point sprites. */
  minPointPickThreshold: 4.0,
  /** Scale factor of camera-to-target distance used for point-sprite raycasting threshold. */
  pointPickThresholdScale: 0.015,
} as const;

export const LINK_VISUAL_CONFIG = {
  highlightedBaseWidth: 1.8,
  highlightedWeightScale: 0.5,
  highlightedMaxWidth: 4.2,
  defaultBaseWidth: 0.6,
  defaultWeightScale: 0.45,
  defaultMaxWidth: 3.2,
  highlightedParticles: 3,
  maxDefaultParticles: 4,
  baseParticleSpeed: 0.003,
  particleSpeedWeightScale: 0.0012,
  particleWidth: 1.8,
  highlightedColor: "rgba(245, 158, 11, 0.85)",
  dimmedColor: "rgba(148, 163, 184, 0.05)",
  multiSessionColor: "rgba(245, 158, 11, 0.48)",
  singleSessionColor: "rgba(148, 163, 184, 0.22)",
  backgroundDefaultOpacity: 0.22,
  backgroundDimmedOpacity: 0.04,
  cullNearDistance: 140.0,
  cullFarDistance: 360.0,
  cullAlphaCutoff: 0.01,
  cullScaleReferenceDistance: 260.0,
  cullNearScaleFactor: 0.85,
  cullFarScaleFactor: 1.45,
  activeLinkColor: "#f59e0b",
  activeLinkOpacity: 0.85,
  multiSessionHex: "#f59e0b",
  singleSessionHex: "#94a3b8",
  activeTubeRadiusScale: 0.22,
  activeTubeMinRadius: 0.28,
  activeTubeMaxRadius: 1.0,
  activeTubeRadialSegments: 6,
  zoomFadeStartDistance: 300,
  zoomFadeEndDistance: 650,
} as const;

export const CAMERA_CONFIG = {
  defaultWidth: 1200,
  defaultHeight: 800,
  fov: 50,
  near: 1,
  far: 15000,
  initialX: 0,
  initialY: 260,
  initialZ: 580,
  dampingFactor: 0.08,
  maxPixelRatio: 1.5,
  clickDragThresholdPx: 5,
  selectedNodeDistance: 130,
  selectedNodeElevationY: 25,
  selectedNodeTransitionMs: 800,
  minClumpRadius: 60,
  minClumpViewDistance: 150,
  clumpViewDistanceScale: 2.1,
  clumpElevationScaleY: 0.4,
  clumpElevationOffsetY: 45,
  clumpTransitionMs: 900,
  motionEpsilonSq: 0.0001,
} as const;
