export interface Album {
  readonly id: number;
  readonly title: string;
  readonly release_year: number;
  readonly label: string;
  readonly is_leader: number;
}

export interface Track {
  readonly id: number;
  readonly title: string;
  readonly track_number: number;
}

export interface TimelineAlbum {
  readonly id: number;
  readonly title: string;
  readonly instrument: string;
}

export interface TimelineMusician {
  readonly id: number;
  readonly name: string;
  readonly albums: readonly TimelineAlbum[];
}

export interface TimelineYear {
  readonly year: number;
  readonly musicians: readonly TimelineMusician[];
}
