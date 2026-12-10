import { useMemo } from "react";
import type { MusicianGraphData, RawNetworkData } from "../types/network";
import { computeNetworkLayout } from "../utils/networkLayout";
import {
  parseRawNetworkData,
  transformNetworkJsonToGraph,
} from "../utils/networkTransform";

export { parseRawNetworkData };

/**
 * Memoizes graph transformation and deterministic 3D layout for the musician
 * collaboration network so coordinates compute once per raw dataset load.
 */
export function useMusicianNetworkData(
  raw: RawNetworkData | null,
): MusicianGraphData {
  return useMemo(
    () => computeNetworkLayout(transformNetworkJsonToGraph(raw)),
    [raw],
  );
}
