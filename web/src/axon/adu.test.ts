/**
 * ADU volumes for the 3D view: every outside option draws a finite volume, and the
 * interior options (split, attic, basement) add none.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cardPlan } from '../pages/Overview';
import { OPTIONS } from '../rules/options';
import { RULES } from '../rules/constants';
import type { Parcel } from '../rules/types';
import { aduSolids } from './adu';
import { indexFromGeoJSON } from './load';
import { buildScene } from './render';

const DATA = resolve(__dirname, '../../public/data');
const parcels = JSON.parse(readFileSync(resolve(DATA, 'parcels.json'), 'utf8')) as Record<string, Parcel>;
const index = indexFromGeoJSON(
  JSON.parse(readFileSync(resolve(DATA, 'parcels.geojson'), 'utf8')),
  JSON.parse(readFileSync(resolve(DATA, 'buildings.geojson'), 'utf8')),
);
const sample = Object.values(parcels)
  .filter((p) => p.frontAngle != null && index.has(p.id))
  .filter((_, i) => i % 40 === 0);

// Attic and floor change the house itself, so they add no separate volume.
const NO_VOLUME = new Set(['attic', 'floor']);

describe('ADU volumes in the 3D sketch', () => {
  it('draws a finite, non-empty ADU for every option except attic and floor', () => {
    let checked = 0;
    for (const p of sample) {
      const model = index.generate({ id: p.id, frontAngle: p.frontAngle!, stories: Math.max(1, Math.floor(p.stories ?? 1)), roofType: p.roofType ?? null });
      for (const o of OPTIONS) {
        const solids = aduSolids(cardPlan(o, p), model);
        if (NO_VOLUME.has(o.id)) {
          expect(solids.length).toBe(0);
          continue;
        }
        for (const s of solids) {
          for (const [x, y] of s.ring) expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true);
          expect(s.z1).toBeGreaterThan(s.z0);
          expect(s.opacity ?? 1).toBeGreaterThan(0);
        }
        expect(solids.length).toBeGreaterThan(0);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('renders the pink ADU in the scene for an outside option', () => {
    const p = sample[0];
    const model = index.generate({ id: p.id, frontAngle: p.frontAngle!, stories: 2, roofType: p.roofType ?? null });
    const o = OPTIONS.find((x) => x.id === 'backyard')!;
    const scene = buildScene(model, { extra: aduSolids(cardPlan(o, p), model) });
    const pink = scene.polys.filter((poly) => poly.fill === '#f2a0b0' || poly.fill === '#e0879a' || poly.fill === '#f7c3cd');
    expect(pink.length).toBeGreaterThan(0);
  });

  it('keeps a backyard ADU separate from the house by the rules\' minimum separation', () => {
    const o = OPTIONS.find((x) => x.id === 'backyard')!;
    let checked = 0;
    for (const p of sample) {
      const model = index.generate({ id: p.id, frontAngle: p.frontAngle!, stories: 2, roofType: p.roofType ?? null });
      const primary = model.buildings.find((b) => b.primary);
      if (!primary) continue;
      const xs = primary.footprint.map((q) => q[0]);
      const ys = primary.footprint.map((q) => q[1]);
      const [hx0, hx1, hy0, hy1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      for (const solid of aduSolids(cardPlan(o, p), model)) {
        const rx = solid.ring.map((q) => q[0]);
        const ry = solid.ring.map((q) => q[1]);
        const gapX = Math.max(hx0 - Math.max(...rx), Math.min(...rx) - hx1, 0);
        const gapY = Math.max(hy0 - Math.max(...ry), Math.min(...ry) - hy1, 0);
        expect(Math.hypot(gapX, gapY)).toBeGreaterThanOrEqual(RULES.detachedMinSeparationFt - 0.01);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
});
