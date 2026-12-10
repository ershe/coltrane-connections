export type MusicianRole =
  | "Saxophone"
  | "Trumpet"
  | "Trombone"
  | "Flute"
  | "Clarinet"
  | "Piano"
  | "Guitar"
  | "Bass"
  | "Drums"
  | "Vibraphone"
  | "Strings"
  | "Vocals"
  | "Other";

export interface RawNetworkMusician {
  id: number;
  name: string;
  primary_instrument: string;
  x?: number;
  y?: number;
  z?: number;
}

export interface RawNetworkRelationship {
  session_id: number;
  musician_id: number;
  instrument: string;
  role: string;
  session_date: string | null;
  album_title?: string | null;
  release_year?: number | null;
  is_leader?: number;
}

export interface RawNetworkData {
  musicians: RawNetworkMusician[];
  relationships: RawNetworkRelationship[];
}

export interface MusicianNode {
  id: string;
  name: string;
  role: MusicianRole;
  instruments: string[];
  sessionCount: number;
  albums: string[];
  earliestYear: number | null;
  medianYear: number | null;
  earliestSessionYear: number | null;
  sessionYears: number[];
  isColtrane: boolean;
  x?: number;
  y?: number;
  z?: number;
  vx?: number;
  vy?: number;
  vz?: number;
  fx?: number;
  fy?: number;
  fz?: number;
}

export interface MusicianLink {
  source: string | MusicianNode;
  target: string | MusicianNode;
  weight: number;
  albums: string[];
}

export interface RecordClump {
  id: string;
  title: string;
  releaseYear: number | null;
  musicianIds: string[];
}

export interface MusicianGraphData {
  nodes: MusicianNode[];
  links: MusicianLink[];
  records: RecordClump[];
}
