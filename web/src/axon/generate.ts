/**
 * Axon generator: builds the isometric model for one parcel from the site's own
 * geometry. Shared by the browser (live) and tests. Output matches the shape of the
 * axon JSON files in the project's Drive (lot/buildings in local feet, origin at the
 * lot centroid, street at the bottom).
 *
 * Projection and frontAngle must stay in step with web/scripts/add_axon_fields.py.
 */

export type LonLat = [number, number];
export type Pt = [number, number];

/** Must match REF_LAT / REF_LON in web/scripts/add_axon_fields.py. */
export const REF_LAT = 42.27;
export const REF_LON = -71.09;
const FT_PER_M = 3.28084;

/** Context radius, in feet, measured from the lot centroid to a neighbour's centroid. */
export const CONTEXT_RADIUS_FT = 250;

/** Floor-to-floor height used for wall_h. */
const STORY_FT = 10;

/** Default roof height by assessor roof code (first letter). Gable is the fallback. */
const DEFAULT_ROOF_H: Record<string, number> = { G: 8, H: 7, F: 0, L: 10, S: 9, M: 10 };

export interface SiteParcelGeo {
  id: string;
  ring: LonLat[];
}

export interface SiteBuildingGeo {
  parcelId: string;
  primary: boolean;
  ring: LonLat[];
}

export interface AxonParcelInput {
  id: string;
  /** Rotation in degrees from parcels.json (frontAngle). */
  frontAngle: number;
  /** Number of floors: the user's answer, or the city record floored. */
  stories: number;
  /** Assessor roof code, e.g. "G - Gable". Null falls back to gable. */
  roofType: string | null;
}

export interface AxonBuilding {
  primary: boolean;
  stories: number;
  wall_h: number;
  roof_h: number;
  roof_type: string;
  footprint: Pt[];
}

export interface AxonModel {
  pid: string;
  lot: Pt[];
  buildings: AxonBuilding[];
  context_lots: Pt[][];
  context_bldgs: Pt[][];
}

/** Equirectangular projection around the reference point, in feet (x east, y north). */
export function toLocalFt([lon, lat]: LonLat): Pt {
  const phi = (REF_LAT * Math.PI) / 180;
  const mPerLat = 111132.92 - 559.82 * Math.cos(2 * phi) + 1.175 * Math.cos(4 * phi);
  const mPerLon = 111412.84 * Math.cos(phi) - 93.5 * Math.cos(3 * phi);
  return [(lon - REF_LON) * mPerLon * FT_PER_M, (lat - REF_LAT) * mPerLat * FT_PER_M];
}

/** Area centroid of a closed ring. */
export function ringCentroid(ring: Pt[]): Pt {
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const [x0, y0] = ring[i];
    const [x1, y1] = ring[i + 1];
    const cross = x0 * y1 - x1 * y0;
    a += cross;
    cx += (x0 + x1) * cross;
    cy += (y0 + y1) * cross;
  }
  a /= 2;
  return [cx / (6 * a), cy / (6 * a)];
}

/** Rotate counter-clockwise by `deg` (standard y-up axes). */
export function rotate([x, y]: Pt, deg: number): Pt {
  const r = (deg * Math.PI) / 180;
  return [x * Math.cos(r) - y * Math.sin(r), x * Math.sin(r) + y * Math.cos(r)];
}

/** Indexes the site's parcels and buildings once, then generates any parcel's model. */
export class AxonIndex {
  private readonly parcels: { id: string; ring: Pt[]; centroid: Pt }[];
  private readonly byId = new Map<string, number>();
  private readonly buildingsByParcel = new Map<string, { primary: boolean; ring: Pt[] }[]>();

  constructor(parcels: SiteParcelGeo[], buildings: SiteBuildingGeo[]) {
    this.parcels = parcels.map((p, i) => {
      const ring = p.ring.map(toLocalFt);
      this.byId.set(p.id, i);
      return { id: p.id, ring, centroid: ringCentroid(ring) };
    });
    for (const b of buildings) {
      const list = this.buildingsByParcel.get(b.parcelId) ?? [];
      list.push({ primary: b.primary, ring: b.ring.map(toLocalFt) });
      this.buildingsByParcel.set(b.parcelId, list);
    }
  }

  /** True if the parcel is in the site data. The generator never draws anything else. */
  has(id: string): boolean {
    return this.byId.has(id);
  }

  generate(input: AxonParcelInput): AxonModel {
    const idx = this.byId.get(input.id);
    if (idx === undefined) throw new Error(`Parcel ${input.id} is not in the site data`);
    const self = this.parcels[idx];
    const [cx, cy] = self.centroid;
    const place = (p: Pt): Pt => {
      const [x, y] = rotate([p[0] - cx, p[1] - cy], input.frontAngle);
      return [round2(x), round2(y)];
    };
    const roofType = input.roofType ?? 'G - Gable';
    const roofH = DEFAULT_ROOF_H[roofType.charAt(0)] ?? DEFAULT_ROOF_H.G;
    const wallH = STORY_FT * input.stories;

    const own = this.buildingsByParcel.get(input.id) ?? [];
    const buildings: AxonBuilding[] = own.map((b) =>
      b.primary
        ? { primary: true, stories: input.stories, wall_h: wallH, roof_h: roofH, roof_type: roofType, footprint: b.ring.map(place) }
        : { primary: false, stories: 1, wall_h: STORY_FT, roof_h: 0, roof_type: 'F - Flat', footprint: b.ring.map(place) },
    );

    const near = this.parcels
      .filter((p, i) => i !== idx && Math.hypot(p.centroid[0] - cx, p.centroid[1] - cy) <= CONTEXT_RADIUS_FT);
    const context_lots = near.map((p) => p.ring.map(place));
    const context_bldgs = near.flatMap((p) => (this.buildingsByParcel.get(p.id) ?? []).map((b) => b.ring.map(place)));

    return { pid: input.id, lot: self.ring.map(place), buildings, context_lots, context_bldgs };
  }
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
