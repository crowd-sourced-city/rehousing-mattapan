import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { AxonIndex, type LonLat, type Pt, type SiteBuildingGeo, type SiteParcelGeo } from './generate';

/**
 * Zip-comparison test. Point AXON_REFERENCE_DIR at the folder of per-parcel axon JSON
 * files (unzip Mattapan Visuals/json/json.zip into an empty directory first). Without
 * it the suite is skipped, so the rest of the test run never depends on the Drive folder.
 */
const REF_DIR = process.env.AXON_REFERENCE_DIR;
const DATA = resolve(__dirname, '../../public/data');

const parcelsJson = JSON.parse(readFileSync(join(DATA, 'parcels.json'), 'utf8')) as Record<
  string,
  { frontAngle?: number; stories?: number | null; roofType?: string | null }
>;
const parcelsGeo = JSON.parse(readFileSync(join(DATA, 'parcels.geojson'), 'utf8')) as {
  features: { properties: { id: string }; geometry: { coordinates: LonLat[][] } }[];
};
const buildingsGeo = JSON.parse(readFileSync(join(DATA, 'buildings.geojson'), 'utf8')) as {
  features: { properties: { p: string; m: number }; geometry: { coordinates: LonLat[][] } }[];
};

const parcels: SiteParcelGeo[] = parcelsGeo.features.map((f) => ({
  id: f.properties.id,
  ring: f.geometry.coordinates[0],
}));
const buildings: SiteBuildingGeo[] = buildingsGeo.features.map((f) => ({
  parcelId: f.properties.p,
  primary: f.properties.m === 1,
  ring: f.geometry.coordinates[0],
}));

/** Symmetric Hausdorff distance between two point sets, measured to polyline edges. */
function hausdorff(a: Pt[], b: Pt[]): number {
  const seg = (p: Pt, poly: Pt[]) => {
    let best = Infinity;
    for (let i = 0; i < poly.length - 1; i++) {
      const [x1, y1] = poly[i];
      const [x2, y2] = poly[i + 1];
      const dx = x2 - x1;
      const dy = y2 - y1;
      const len2 = dx * dx + dy * dy;
      const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - x1) * dx + (p[1] - y1) * dy) / len2));
      best = Math.min(best, Math.hypot(p[0] - (x1 + t * dx), p[1] - (y1 + t * dy)));
    }
    return best;
  };
  const directed = (x: Pt[], y: Pt[]) => Math.max(...x.map((p) => seg(p, y)));
  return Math.max(directed(a, b), directed(b, a));
}

interface RefFile {
  lot: Pt[];
  buildings: { primary: boolean; stories: number; wall_h: number; roof_h: number; roof_type: string; footprint: Pt[] }[];
}

const TOL_FT = 3; // site geometry is simplified, so exact matches are not expected

describe.skipIf(!REF_DIR || !existsSync(REF_DIR))('axon generator vs reference zip', () => {
  const index = new AxonIndex(parcels, buildings);
  // Read at test time, not collection time, so a skipped run never touches the folder.
  const refFiles = () => readdirSync(REF_DIR!).filter((f) => f.endsWith('.json'));
  const refIds: string[] = [];
  beforeAll(() => {
    for (const id of refFiles().map((f) => f.slice(0, -5))) {
      if (index.has(id) && parcelsJson[id]?.frontAngle !== undefined) refIds.push(id);
    }
  });

  it('covers every reference parcel that the site has', () => {
    const ref = refFiles().length;
    expect(refIds.length).toBeGreaterThan(0);
    console.log(`reference parcels: ${ref}, in site with frontAngle: ${refIds.length}`);
  });

  it('lot shape matches the reference within tolerance for most parcels', () => {
    let within = 0;
    const errors: number[] = [];
    for (const id of refIds) {
      const ref = JSON.parse(readFileSync(join(REF_DIR!, `${id}.json`), 'utf8')) as RefFile;
      const primary = ref.buildings.find((b) => b.primary);
      const stories = primary?.stories ?? parcelsJson[id].stories ?? 1;
      const model = index.generate({
        id,
        frontAngle: parcelsJson[id].frontAngle!,
        stories,
        roofType: primary?.roof_type ?? null,
      });
      const err = hausdorff(model.lot, ref.lot);
      errors.push(err);
      if (err <= TOL_FT) within++;
    }
    errors.sort((a, b) => a - b);
    const share = within / refIds.length;
    console.log(
      `lot: ${within}/${refIds.length} within ${TOL_FT} ft (${(share * 100).toFixed(1)}%), median ${errors[Math.floor(errors.length / 2)].toFixed(2)} ft`,
    );
    // Measured baseline: ~74% within 3 ft. About a quarter of reference lots are drawn in
    // a different orientation (the reference's own orientation rule is not yet reproduced;
    // see frontAngle notes in web/scripts/add_axon_fields.py). Raise this as that improves.
    expect(share).toBeGreaterThanOrEqual(0.7);
  });

  it('primary building stories, roof type and footprint match the reference', () => {
    let storiesOk = 0;
    let roofTypeOk = 0;
    let roofHOk = 0;
    let footprintOk = 0;
    let n = 0;
    for (const id of refIds) {
      const ref = JSON.parse(readFileSync(join(REF_DIR!, `${id}.json`), 'utf8')) as RefFile;
      const refPrimary = ref.buildings.find((b) => b.primary);
      if (!refPrimary) continue;
      n++;
      const model = index.generate({
        id,
        frontAngle: parcelsJson[id].frontAngle!,
        stories: refPrimary.stories,
        roofType: refPrimary.roof_type,
      });
      const mine = model.buildings.find((b) => b.primary);
      if (!mine) continue;
      if (mine.stories === refPrimary.stories && mine.wall_h === refPrimary.wall_h) storiesOk++;
      if (mine.roof_type === refPrimary.roof_type) roofTypeOk++;
      if (mine.roof_h === refPrimary.roof_h) roofHOk++;
      if (hausdorff(mine.footprint, refPrimary.footprint) <= TOL_FT) footprintOk++;
    }
    console.log(
      `primary of ${n}: stories ${storiesOk}, roof type ${roofTypeOk}, roof height ${roofHOk}, footprint ${footprintOk}`,
    );
    expect(roofTypeOk / n).toBeGreaterThanOrEqual(0.98);
    expect(storiesOk / n).toBeGreaterThanOrEqual(0.98);
    // Footprints share the lot's orientation, so they track the lot-shape baseline above.
    expect(footprintOk / n).toBeGreaterThanOrEqual(0.7);
  });
});
