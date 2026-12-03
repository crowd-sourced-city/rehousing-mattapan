#!/usr/bin/env python3
"""Add the per-parcel fields the axon generator needs to public/data/parcels.json.

  frontAngle  Rotation, in degrees (0-360), that turns the parcel so its street-facing
              edge is level with the street at the bottom of the drawing. Applied to
              the local-feet geometry by web/src/axon/generate.ts.
  roofType    Assessor roof code (e.g. "G - Gable") from parcels_2025, or null.

Inputs (pass paths; these live outside the repo's tracked files):
  --edges   outputs/parcel_edges.geojson   (EPSG:2249, edge_type "front" rows)
  --assess  raw/parcels_2025_mattapan.geojson  (ROOF_STRUCTURE, MAP_PAR_ID)

Fallback when a parcel has no front edge: its longest lot side is treated as the front.

Known limits (measured against the reference axon files):
  - About 74% of reference lots fall within 3 ft of the generator's output. The rest are
    drawn in a different orientation: some reference lots put the street on the left or
    right, and the rule for that is not reproduced. Some front edges are also misclassified.
  - Non-primary buildings are drawn as one-story flat roofs; the reference varies.

Run with the building_codes env (needs geopandas + pyproj):
  /opt/anaconda3/envs/building_codes/bin/python -I web/scripts/add_axon_fields.py \
      --edges outputs/parcel_edges.geojson --assess raw/parcels_2025_mattapan.geojson
"""

import argparse
import json
import math
from pathlib import Path

import geopandas as gpd
from pyproj import Transformer

WEB = Path(__file__).resolve().parents[1]
REF_LAT, REF_LON = 42.27, -71.09  # must match REF_LAT/REF_LON in web/src/axon/generate.ts
FT_PER_M = 3.28084
TO_WGS84 = Transformer.from_crs(2249, 4326, always_xy=True)


def local_ft(lon, lat):
    """Equirectangular projection around the reference point, in feet (x east, y north)."""
    phi = math.radians(REF_LAT)
    m_per_lat = 111132.92 - 559.82 * math.cos(2 * phi) + 1.175 * math.cos(4 * phi)
    m_per_lon = 111412.84 * math.cos(phi) - 93.5 * math.cos(3 * phi)
    return ((lon - REF_LON) * m_per_lon * FT_PER_M, (lat - REF_LAT) * m_per_lat * FT_PER_M)


def centroid(ring):
    """Area centroid of a closed ring."""
    a = cx = cy = 0.0
    for (x0, y0), (x1, y1) in zip(ring, ring[1:]):
        cross = x0 * y1 - x1 * y0
        a += cross
        cx += (x0 + x1) * cross
        cy += (y0 + y1) * cross
    a /= 2
    return (cx / (6 * a), cy / (6 * a))


def front_rotation(ring, p0, p1):
    """Rotation (deg, 0-360) that levels the edge p0->p1 with it lying at the bottom."""
    dx, dy = p1[0] - p0[0], p1[1] - p0[1]
    d = (-math.degrees(math.atan2(dy, dx))) % 360
    mx, my = (p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2
    cx, cy = centroid(ring)
    mx, my = mx - cx, my - cy
    rad = math.radians(d)
    y_after = mx * math.sin(rad) + my * math.cos(rad)  # y of midpoint after rotating by d
    if y_after > 0:
        d = (d + 180) % 360
    return round(d, 2)


def ring_from_feature(feature):
    coords = feature["geometry"]["coordinates"]
    return [local_ft(lon, lat) for lon, lat in coords[0]]


def longest_side(ring):
    return max(zip(ring, ring[1:]), key=lambda s: math.dist(*s))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--parcels-json", default=WEB / "public/data/parcels.json", type=Path)
    ap.add_argument("--parcels-geojson", default=WEB / "public/data/parcels.geojson", type=Path)
    ap.add_argument("--edges", required=True, type=Path)
    ap.add_argument("--assess", required=True, type=Path)
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    parcels = json.loads(args.parcels_json.read_text())
    geo = json.loads(args.parcels_geojson.read_text())
    edges = gpd.read_file(args.edges)
    edges["MAP_PAR_ID"] = edges.MAP_PAR_ID.astype(str)
    front = edges[edges.edge_type == "front"]
    longest_front = {}
    for pid, grp in front.groupby("MAP_PAR_ID"):
        longest_front[pid] = grp.sort_values("edge_length").iloc[-1].geometry

    assess = {}
    for f in json.loads(args.assess.read_text())["features"]:
        props = f["properties"]
        assess[str(props["MAP_PAR_ID"])] = props.get("ROOF_STRUCTURE") or None

    stats = {"front": 0, "fallback": 0}
    geo_by_id = {f["properties"]["id"]: f for f in geo["features"]}
    for pid, rec in parcels.items():
        ring = ring_from_feature(geo_by_id[pid])
        geom = longest_front.get(pid)
        if geom is not None:
            stats["front"] += 1
            a = [TO_WGS84.transform(x, y) for x, y in geom.coords]
            p0, p1 = local_ft(*a[0]), local_ft(*a[-1])
        else:
            stats["fallback"] += 1
            p0, p1 = longest_side(ring)
        rec["frontAngle"] = front_rotation(ring, p0, p1)
        rec["roofType"] = assess.get(pid)

    print(f"parcels: {len(parcels)}  front edge: {stats['front']}  fallback: {stats['fallback']}")
    if args.dry_run:
        return
    args.parcels_json.write_text(json.dumps(parcels, separators=(",", ":")))
    print(f"wrote {args.parcels_json}")


if __name__ == "__main__":
    main()
