import type { AxonModel, Pt } from './generate';

/**
 * Isometric drawing of an axon model, as flat SVG-ready polygons. Plan coordinates are
 * feet (x east, y north), street at the bottom. The viewer stands on the street side,
 * so faces that point toward the street are visible.
 *
 * Every building is a solid: walls from z0 to z1, then a roof. Gable and hip roofs sit
 * on the footprint's minimum-area rectangle, so they are a simplified envelope, not the
 * exact roof shape of the reference drawings.
 */

const COS30 = Math.cos(Math.PI / 6);
const SIN30 = Math.sin(Math.PI / 6);
/** Viewer direction, from the drawing toward the eye: street side, and above. */
const VIEW: [number, number, number] = [-1, -1, 2];
/** Height used for context buildings, which the model does not measure. */
const CONTEXT_H = 20;
/** Height of one storey, used when a new floor is added. */
export const STOREY_FT = 10;

export type RoofKind = 'gable' | 'hip' | 'flat' | 'none';

export interface Palette {
  wall: string;
  side: string;
  roof: string;
  stroke: string;
}

/** A solid: walls from z0 up to z1, then a roof of height roofH on top. */
export interface Solid {
  ring: Pt[];
  z0: number;
  z1: number;
  roofH: number;
  roof: RoofKind;
  palette: Palette;
  /** 1 = opaque (default). Lower values are see-through. */
  opacity?: number;
  /** Draw order group: 0.5 below-ground volumes, 1 solids (default, sorted by depth), 2 drawn last. */
  layer?: number;
}

export interface Poly {
  points: string;
  fill: string;
  stroke: string;
  opacity: number;
}

export interface Scene {
  polys: Poly[];
  viewBox: { x: number; y: number; w: number; h: number };
}

export const PALETTE = {
  ground: '#efeae2',
  groundStroke: '#8a8f96',
  contextGround: '#f7f5f1',
  house: { wall: '#c6c0b5', side: '#aea79b', roof: '#dcd7cf', stroke: '#5f646b' } as Palette,
  // Neighbours are paler and see-through, so the subject lot is the focus.
  context: { wall: '#ebe7e0', side: '#e2ddd4', roof: '#f1eee8', stroke: '#cfc9bd' } as Palette,
  adu: { wall: '#f2a0b0', side: '#e0879a', roof: '#f7c3cd', stroke: '#a8566a' } as Palette,
};

type V3 = [number, number, number];

/** Screen position of a plan point at height z (feet). */
export function iso(x: number, y: number, z: number): Pt {
  return [(x - y) * COS30, -(x + y) * SIN30 - z];
}

/** Signed area of an open ring (the closing edge is implied). */
function signedArea(ring: Pt[]): number {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x0, y0] = ring[i];
    const [x1, y1] = ring[(i + 1) % ring.length];
    a += x0 * y1 - x1 * y0;
  }
  return a / 2;
}

function counterClockwise(ring: Pt[]): Pt[] {
  const open = ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1] ? ring.slice(0, -1) : ring;
  return signedArea(open) >= 0 ? open : [...open].reverse();
}

function toPoints(pts: Pt[]): string {
  return pts.map(([x, y]) => `${round(x)},${round(y)}`).join(' ');
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}

function cross(a: V3, b: V3): V3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function sub(a: V3, b: V3): V3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function dot(a: V3, b: V3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

interface Face {
  pts: V3[];
  normal: V3;
  fill: string;
  stroke: string;
}

/** Faces of one solid, with normals pointing away from the solid's centre. */
function faceList(s: Solid): Face[] {
  const ring = counterClockwise(s.ring);
  const faces: Face[] = [];
  const pal = s.palette;
  const cx = ring.reduce((a, p) => a + p[0], 0) / ring.length;
  const cy = ring.reduce((a, p) => a + p[1], 0) / ring.length;
  const mid = (s.z0 + s.z1 + s.roofH) / 2;

  // Walls: outward normal of a counter-clockwise edge is (dy, -dx).
  if (s.z1 > s.z0) {
    for (let i = 0; i < ring.length; i++) {
      const [ax, ay] = ring[i];
      const [bx, by] = ring[(i + 1) % ring.length];
      faces.push({
        pts: [
          [ax, ay, s.z0],
          [bx, by, s.z0],
          [bx, by, s.z1],
          [ax, ay, s.z1],
        ],
        normal: [by - ay, -(bx - ax), 0],
        fill: pal.wall,
        stroke: pal.stroke,
      });
    }
  }

  if (s.roof === 'none' || s.roofH <= 0 || s.roof === 'flat') {
    if (s.roof === 'flat' || (s.roofH <= 0 && s.roof !== 'none')) {
      faces.push({
        pts: ring.map(([x, y]) => [x, y, s.z1] as V3),
        normal: [0, 0, 1],
        fill: pal.roof,
        stroke: pal.stroke,
      });
    }
    return faces;
  }

  // Roofs sit on the footprint's minimum rectangle, with its long side as the ridge axis.
  const r = minRect(ring);
  const zr = s.z1 + s.roofH;
  const { u0, u1, v0, v1, cos, sin } = r;
  const P = (u: number, v: number, z: number): V3 => [u * cos - v * sin, u * sin + v * cos, z];
  const vm = (v0 + v1) / 2;
  const roofFaces: V3[][] = [];
  if (s.roof === 'gable') {
    roofFaces.push([P(u0, v0, s.z1), P(u1, v0, s.z1), P(u1, vm, zr), P(u0, vm, zr)]);
    roofFaces.push([P(u0, v1, s.z1), P(u1, v1, s.z1), P(u1, vm, zr), P(u0, vm, zr)]);
    roofFaces.push([P(u0, v0, s.z1), P(u0, v1, s.z1), P(u0, vm, zr)]);
    roofFaces.push([P(u1, v0, s.z1), P(u1, v1, s.z1), P(u1, vm, zr)]);
  } else {
    // Hip: the ridge is shorter than the footprint by one width at each end.
    const w = v1 - v0;
    let a = u0 + w / 2;
    let b = u1 - w / 2;
    if (b < a) a = b = (u0 + u1) / 2;
    roofFaces.push([P(u0, v0, s.z1), P(u1, v0, s.z1), P(b, vm, zr), P(a, vm, zr)]);
    roofFaces.push([P(u0, v1, s.z1), P(u1, v1, s.z1), P(b, vm, zr), P(a, vm, zr)]);
    roofFaces.push([P(u0, v0, s.z1), P(u0, v1, s.z1), P(a, vm, zr)]);
    roofFaces.push([P(u1, v0, s.z1), P(u1, v1, s.z1), P(b, vm, zr)]);
  }
  for (const pts of roofFaces) {
    let n = cross(sub(pts[1], pts[0]), sub(pts[2], pts[0]));
    const centre: V3 = [cx, cy, mid];
    const fc: V3 = pts.reduce((acc, p) => [acc[0] + p[0] / pts.length, acc[1] + p[1] / pts.length, acc[2] + p[2] / pts.length], [0, 0, 0] as V3);
    if (dot(n, sub(fc, centre)) < 0) n = [-n[0], -n[1], -n[2]];
    faces.push({ pts, normal: n, fill: pal.roof, stroke: pal.stroke });
  }
  return faces;
}

/** Minimum-area rectangle of a ring, with u along the longer side. */
function minRect(ring: Pt[]): { u0: number; u1: number; v0: number; v1: number; cos: number; sin: number } {
  let best: { area: number; theta: number } | null = null;
  for (let i = 0; i < ring.length; i++) {
    const dx = ring[(i + 1) % ring.length][0] - ring[i][0];
    const dy = ring[(i + 1) % ring.length][1] - ring[i][1];
    if (dx === 0 && dy === 0) continue;
    const theta = Math.atan2(dy, dx);
    const b = bounds(ring, theta);
    const area = (b.u1 - b.u0) * (b.v1 - b.v0);
    if (!best || area < best.area) best = { area, theta };
  }
  let theta = best ? best.theta : 0;
  let b = bounds(ring, theta);
  if (b.u1 - b.u0 < b.v1 - b.v0) {
    theta += Math.PI / 2;
    b = bounds(ring, theta);
  }
  return { ...b, cos: Math.cos(theta), sin: Math.sin(theta) };
}

function bounds(ring: Pt[], theta: number) {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  let u0 = Infinity;
  let u1 = -Infinity;
  let v0 = Infinity;
  let v1 = -Infinity;
  for (const [x, y] of ring) {
    const u = x * c + y * s;
    const v = -x * s + y * c;
    u0 = Math.min(u0, u);
    u1 = Math.max(u1, u);
    v0 = Math.min(v0, v);
    v1 = Math.max(v1, v);
  }
  return { u0, u1, v0, v1 };
}

/** Draws one solid's faces: hidden faces first, then visible ones far-to-near. */
function solidPolys(s: Solid): { polys: Poly[]; depth: number } {
  const faces = faceList(s);
  const hidden: Poly[] = [];
  const visible: { poly: Poly; depth: number }[] = [];
  const opacity = s.opacity ?? 1;
  for (const f of faces) {
    const poly = { points: toPoints(f.pts.map(([x, y, z]) => iso(x, y, z))), fill: f.fill, stroke: f.stroke, opacity };
    if (dot(f.normal, VIEW) > 0) {
      const fc = f.pts.reduce((a, p) => a + (p[0] + p[1]) / f.pts.length, 0);
      visible.push({ poly, depth: fc });
    } else {
      hidden.push(poly);
    }
  }
  visible.sort((a, b) => b.depth - a.depth);
  const ring = s.ring;
  const depth = ring.reduce((a, p) => a + p[0] + p[1], 0) / ring.length;
  return { polys: [...hidden, ...visible.map((v) => v.poly)], depth };
}

/**
 * Solids for each existing building, changed for the option: a new storey on the house
 * (floor), a pink roof (attic), or a see-through house (split, which has the ADU inside).
 */
export function houseSolids(model: AxonModel, kind?: string): Solid[] {
  const out: Solid[] = [];
  for (const ring of model.context_bldgs) {
    out.push({ ring, z0: 0, z1: CONTEXT_H, roofH: 8, roof: 'gable', palette: PALETTE.context, opacity: 0.55 });
  }
  for (const b of model.buildings) {
    const roof: RoofKind = b.roof_type.startsWith('F') ? 'flat' : b.roof_type.startsWith('H') ? 'hip' : 'gable';
    if (b.primary && kind === 'floor') {
      const top = b.wall_h + STOREY_FT;
      out.push({ ring: b.footprint, z0: 0, z1: b.wall_h, roofH: 0, roof: 'none', palette: PALETTE.house });
      out.push({ ring: b.footprint, z0: b.wall_h, z1: top, roofH: 0, roof: 'none', palette: PALETTE.adu });
      out.push({ ring: b.footprint, z0: top, z1: top, roofH: b.roof_h, roof, palette: PALETTE.house });
    } else if (b.primary && kind === 'attic') {
      out.push({ ring: b.footprint, z0: 0, z1: b.wall_h, roofH: b.roof_h, roof, palette: { ...PALETTE.house, roof: PALETTE.adu.roof } });
    } else if (b.primary && kind === 'internal') {
      out.push({ ring: b.footprint, z0: 0, z1: b.wall_h, roofH: b.roof_h, roof, palette: PALETTE.house, opacity: 0.35, layer: 2 });
    } else {
      out.push({ ring: b.footprint, z0: 0, z1: b.wall_h, roofH: b.roof_h, roof, palette: PALETTE.house });
    }
  }
  return out;
}

/**
 * Turns a model into ordered polygons, plus a viewBox framed on the subject lot. `extra`
 * solids (such as a proposed ADU) are drawn in the same depth order as the buildings.
 */
export function buildScene(model: AxonModel, opts: { extra?: Solid[]; kind?: string } = {}): Scene {
  const polys: Poly[] = [];
  // Ground first: context lots, then the subject lot.
  for (const ring of model.context_lots) {
    polys.push({ points: toPoints(counterClockwise(ring).map(([x, y]) => iso(x, y, 0))), fill: PALETTE.contextGround, stroke: PALETTE.context.stroke, opacity: 0.6 });
  }
  polys.push({ points: toPoints(counterClockwise(model.lot).map(([x, y]) => iso(x, y, 0))), fill: PALETTE.ground, stroke: PALETTE.groundStroke, opacity: 1 });

  // Layered: neighbours, then below-ground volumes, then solids far-to-near, then see-through solids.
  const all = [...houseSolids(model, opts.kind), ...(opts.extra ?? [])];
  const solids = all
    .map((s) => ({ layer: s.layer ?? 1, ...solidPolys(s) }))
    .sort((a, b) => a.layer - b.layer || b.depth - a.depth);
  for (const s of solids) polys.push(...s.polys);


  // Frame the subject lot with a margin. Neighbouring lots beyond the frame are clipped.
  const focus: Pt[] = [];
  for (const [x, y] of model.lot) focus.push(iso(x, y, 0));
  for (const b of model.buildings) {
    for (const [x, y] of b.footprint) focus.push(iso(x, y, b.wall_h + b.roof_h));
  }
  for (const s of opts.extra ?? []) {
    for (const [x, y] of s.ring) focus.push(iso(x, y, s.z1 + s.roofH));
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of focus) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  if (!Number.isFinite(minX)) return { polys, viewBox: { x: 0, y: 0, w: 100, h: 100 } };
  const margin = 0.2 * Math.max(maxX - minX, maxY - minY) + 12;
  return {
    polys,
    viewBox: {
      x: round(minX - margin),
      y: round(minY - margin),
      w: round(maxX - minX + margin * 2),
      h: round(maxY - minY + margin * 2),
    },
  };
}
