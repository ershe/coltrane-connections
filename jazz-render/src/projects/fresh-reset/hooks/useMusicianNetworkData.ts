import { useMemo } from "react";
import type { MusicianGraphData, RawNetworkData } from "../types/network";
import {
  parseRawNetworkData,
  transformNetworkJsonToGraph,
} from "../utils/networkTransform";

export { parseRawNetworkData };

/**
 * Memoizes graph transformation for the musician collaboration network.
 */
export function useMusicianNetworkData(
  raw: RawNetworkData | null,
): MusicianGraphData {
  return useMemo(() => transformNetworkJsonToGraph(raw), [raw]);
}
