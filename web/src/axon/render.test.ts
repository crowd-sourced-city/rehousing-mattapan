/**
 * Renders the 3D sketch for a spread of real parcels (no browser needed) and checks the
 * geometry is well-formed: every coordinate is finite, and the drawing has the lot
 * and, where the parcel has one, the house.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { indexFromGeoJSON } from './load';
import { buildScene } from './render';
import type { Parcel } from '../rules/types';

const DATA = resolve(__dirname, '../../public/data');
const parcels = JSON.parse(readFileSync(resolve(DATA, 'parcels.json'), 'utf8')) as Record<string, Parcel>;
const parcelsGeo = JSON.parse(readFileSync(resolve(DATA, 'parcels.geojson'), 'utf8'));
const buildingsGeo = JSON.parse(readFileSync(resolve(DATA, 'buildings.geojson'), 'utf8'));
const index = indexFromGeoJSON(parcelsGeo, buildingsGeo);

// Every 25th parcel that has a front angle: ~150 lots of all kinds.
const sample = Object.values(parcels)
  .filter((p) => p.frontAngle != null)
  .filter((_, i) => i % 25 === 0);

describe('3D sketch rendering', () => {
  it('draws finite geometry for a spread of real parcels', () => {
    for (const p of sample) {
      const model = index.generate({
        id: p.id,
        frontAngle: p.frontAngle!,
        stories: Math.max(1, Math.floor(p.stories ?? 1)),
        roofType: p.roofType ?? null,
      });
      const scene = buildScene(model);
      expect(scene.polys.length).toBeGreaterThan(0);
      for (const poly of scene.polys) {
        for (const pair of poly.points.split(' ')) {
          const [x, y] = pair.split(',').map(Number);
          expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true);
        }
      }
      const { x, y, w, h } = scene.viewBox;
      expect([x, y, w, h].every(Number.isFinite) && w > 0 && h > 0).toBe(true);
    }
  });

  it('draws the existing house after the lot ground', () => {
    const withHouse = sample.find((q) => {
      const m = index.generate({ id: q.id, frontAngle: q.frontAngle!, stories: 2, roofType: q.roofType ?? null });
      return m.buildings.some((b) => b.primary);
    });
    expect(withHouse).toBeDefined();
    const model = index.generate({
      id: withHouse!.id,
      frontAngle: withHouse!.frontAngle!,
      stories: 2,
      roofType: withHouse!.roofType ?? null,
    });
    const scene = buildScene(model);
    // The lot ground is the last ground polygon before any solids; the first solid face is a wall of a building.
    const lotIndex = scene.polys.findIndex((p) => p.fill === '#efeae2');
    const houseIndex = scene.polys.findIndex((p) => p.fill === '#c6c0b5' || p.fill === '#dcd7cf');
    expect(lotIndex).toBeGreaterThanOrEqual(0);
    expect(houseIndex).toBeGreaterThan(lotIndex);
  });
});
