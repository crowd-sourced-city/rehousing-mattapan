import type { PlanSpec } from '../rules/types';
import type { AxonModel, Pt } from './generate';
import { RULES } from '../rules/constants';
import { PALETTE, STOREY_FT, type Solid } from './render';

/**
 * Proposed ADU volumes for the 3D view. Placement follows the same rules as the plan
 * sketch (SitePlan.tsx), converted from its drawing units to feet in the axon frame:
 * the street is at the bottom (lowest y) and the lot's sides are its lowest and highest x.
 *
 * Split puts a pink box in the front half of the house (the house is drawn see-through
 * in render.ts). Basement puts a translucent box below the house. Attic and floor change
 * the house itself (render.ts), so they return no extra volume.
 */

const ADU_H = STOREY_FT; // one storey
const ADU_ROOF_H = 8; // gable

function bbox(ring: Pt[]) {
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (const [x, y] of ring) {
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  return { x0, x1, y0, y1 };
}

export function aduSolids(spec: PlanSpec, model: AxonModel): Solid[] {
  const lot = bbox(model.lot);
  const primary = model.buildings.find((b) => b.primary);
  const house = primary ? bbox(primary.footprint) : { x0: (lot.x0 + lot.x1) / 2, x1: (lot.x0 + lot.x1) / 2, y0: lot.y0 + 20, y1: lot.y0 + 20 };
  const hd = house.y1 - house.y0;

  // Rectangle with a 6 ft minimum side. Like the plan sketch, an ADU that does not fit
  // the lot is still drawn, so the 3D view and the plan agree.
  const rect = (x0: number, x1: number, y0: number, y1: number): Pt[] => {
    const min = 6;
    const grow = (a: number, b: number): [number, number] => {
      if (b - a >= min) return [a, b];
      const c = (a + b) / 2;
      return [c - min / 2, c + min / 2];
    };
    const [X0, X1] = grow(x0, x1);
    const [Y0, Y1] = grow(y0, y1);
    return [
      [X0, Y0],
      [X1, Y0],
      [X1, Y1],
      [X0, Y1],
      [X0, Y0],
    ];
  };
  const solidOf = (ring: Pt[]): Solid => ({ ring, z0: 0, z1: ADU_H, roofH: ADU_ROOF_H, roof: 'gable', palette: PALETTE.adu });
  const solid = (ring: Pt[]): Solid[] => [solidOf(ring)];

  // Detached spot used for backyard ADUs (and garage options with no garage on record).
  // A detached ADU is a separate building: if its spot would touch the house, it moves
  // behind the house with the rules' minimum separation, as the plan sketch does.
  const detached = (w: number, d: number) => {
    const sep = RULES.detachedMinSeparationFt;
    const spot = spec.detachedSpot;
    let r: [number, number, number, number];
    if (spot) {
      const cx = lot.x0 + spot.fromLeft;
      const cy = lot.y0 + spot.fromFront;
      r = [cx - w / 2, cx + w / 2, cy - d / 2, cy + d / 2];
    } else {
      r = [lot.x1 - w - 4, lot.x1 - 4, lot.y0 + 10, lot.y0 + 10 + d];
    }
    const [x0, x1, y0, y1] = r;
    const touches = x0 < house.x1 + sep && x1 > house.x0 - sep && y0 < house.y1 + sep && y1 > house.y0 - sep;
    if (touches) {
      const h = y1 - y0;
      return solid(rect(x0, x1, house.y1 + sep, house.y1 + sep + h));
    }
    return solid(rect(x0, x1, y0, y1));
  };

  switch (spec.kind) {
    case 'rear': {
      const w = spec.aduWidth ?? 12;
      const d = spec.aduDepth ?? 12;
      const cx = (house.x0 + house.x1) / 2;
      return solid(rect(cx - w / 2, cx + w / 2, house.y1, house.y1 + d));
    }
    case 'side': {
      const w = spec.aduWidth ?? 10;
      const d = spec.aduDepth ?? Math.max(8, hd - 5);
      return spec.aduSide === 'left'
        ? solid(rect(house.x0 - w, house.x0, house.y0, house.y0 + d))
        : solid(rect(house.x1, house.x1 + w, house.y0, house.y0 + d));
    }
    case 'front': {
      const w = 0.6 * (house.x1 - house.x0);
      const cx = (house.x0 + house.x1) / 2;
      return solid(rect(cx - w / 2, cx + w / 2, lot.y0 + 3, Math.max(lot.y0 + 9, house.y0 - 3)));
    }
    case 'corner':
      return solid(rect(house.x1, house.x1 + 14, house.y0 + hd * 0.2, house.y0 + hd * 0.8));
    case 'detached':
      return detached(spec.aduWidth ?? 22, spec.aduDepth ?? 24);
    case 'garage': {
      const g = spec.garage;
      if (g) return solid(rect(lot.x0 + g.leftNear, lot.x0 + g.leftFar, lot.y0 + g.frontNear, lot.y0 + g.frontFar));
      return detached(spec.aduWidth ?? 22, spec.aduDepth ?? 24);
    }
    case 'internal': {
      // Front half of the house, ground to the top of the walls (same as the plan sketch).
      const wallH = primary?.wall_h ?? STOREY_FT;
      return [{ ...solidOf(rect(house.x0 + 2, house.x1 - 2, house.y0 + 2, house.y0 + hd / 2)), z0: 0, z1: wallH, roofH: 0, roof: 'none' }];
    }
    case 'basement': {
      // Translucent box below ground, under the whole house footprint.
      return [{ ...solidOf(rect(house.x0, house.x1, house.y0, house.y1)), z0: -STOREY_FT, z1: 0, roofH: 0, roof: 'none', opacity: 0.5, layer: 0.5 }];
    }
    default:
      // attic and floor are drawn on the house itself (see houseSolids).
      return [];
  }
}
