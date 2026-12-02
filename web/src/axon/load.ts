import { AxonIndex, type LonLat, type SiteBuildingGeo, type SiteParcelGeo } from './generate';

interface FC<P> {
  features: { properties: P; geometry: { coordinates: LonLat[][] } }[];
}

/** Builds the index from the parcel and building GeoJSON files the map already uses. */
export function indexFromGeoJSON(
  parcels: FC<{ id: string }>,
  buildings: FC<{ p: string; m: number }>,
): AxonIndex {
  const parcelList: SiteParcelGeo[] = parcels.features.map((f) => ({ id: f.properties.id, ring: f.geometry.coordinates[0] }));
  const buildingList: SiteBuildingGeo[] = buildings.features.map((f) => ({
    parcelId: f.properties.p,
    primary: f.properties.m === 1,
    ring: f.geometry.coordinates[0],
  }));
  return new AxonIndex(parcelList, buildingList);
}

let indexPromise: Promise<AxonIndex> | null = null;

/** Fetched once per page load and shared by every axon view. */
export function loadAxonIndex(): Promise<AxonIndex> {
  if (!indexPromise) {
    const base = import.meta.env.BASE_URL;
    indexPromise = Promise.all([
      fetch(`${base}data/parcels.geojson`).then((r) => {
        if (!r.ok) throw new Error(`Could not load parcel shapes (${r.status})`);
        return r.json() as Promise<FC<{ id: string }>>;
      }),
      fetch(`${base}data/buildings.geojson`).then((r) => {
        if (!r.ok) throw new Error(`Could not load building shapes (${r.status})`);
        return r.json() as Promise<FC<{ p: string; m: number }>>;
      }),
    ]).then(([parcels, buildings]) => indexFromGeoJSON(parcels, buildings));
    indexPromise.catch(() => {
      indexPromise = null; // allow a retry on the next view
    });
  }
  return indexPromise;
}
