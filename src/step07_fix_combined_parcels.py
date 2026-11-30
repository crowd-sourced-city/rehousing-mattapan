"""
Build the cleaned parcel table from the group 2 metrics, the group 3 layers, and
the pipeline's geometry layers.

Inputs (joined on MAP_PAR_ID):
  - group 2 metrics:   mattapan_residential_parcel_metrics_<date>.gpkg
                       (from calculate_mattapan_parcel_fields_v2.py)
  - group 3 working:   mattapan_group3_working.gpkg, layer parcels_zoning_join
                       (flags, zoning_description, max_building_height_ft, and
                       the group 3 coverage values used for Squares + Streets)
  - zoning join:       mattapan_parcels_zoning_join.gpkg, layer parcels_zoning_join
                       (zoning attributes: Zoning_Sub, Front_Setb, and others)
  - zoning polygons:   zoning_mattapan.geojson (defines the parcels kept)
  - parcel source:     parcels_2025_mattapan.geojson (address and use codes)
  - pipeline layers:   parcel_fields, yard_lines and primary_building_lines
                       (from main.py, in outputs/)

Stages, in the order they run:
  1. Select parcels inside the zoning polygons.
  2. Join the group 3, zoning, pipeline geometry, address and condo fields.
  3. Clean columns: drop duplicates and unused columns.
  4. Zoning: zoning code, schema zoning names, coverage limits.
  5. Building-derived fields: attic and basement area.
  6. Derived dimensions: lot width and fire travel distance.

Run from the repository root:

    python -m src.step07_fix_combined_parcels --google-drive --out PATH
    python -m src.step07_fix_combined_parcels --metrics PATH --group3 PATH \\
        --zoning-join PATH --zoning PATH --parcels-raw PATH --out PATH

The input files are never modified.
"""

from __future__ import annotations

import argparse
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
import shapely
from shapely.validation import make_valid

from src.step01_connect_to_drive import find_google_drive


# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------

PARCEL_ID = "MAP_PAR_ID"
PROJECT_CRS = 2249
METRICS_LAYER = "residential_parcel_metrics"
GROUP3_LAYER = "parcels_zoning_join"
ZONING_JOIN_LAYER = "parcels_zoning_join"
OUTPUT_LAYER = "combined_parcels"
METRICS_FILENAME = "mattapan_residential_parcel_metrics_2026-11-12.gpkg"

# Pipeline layers, in the repository's outputs folder.
OUTPUT_DIR = Path("outputs")
DEFAULT_PARCEL_FIELDS = OUTPUT_DIR / "parcel_fields.geojson"
DEFAULT_YARD_LINES = OUTPUT_DIR / "yard_lines.geojson"
DEFAULT_BUILDING_LINES = OUTPUT_DIR / "primary_building_lines.geojson"

# Group 3 fields to bring in. group3 max_coverage_pct is renamed because the
# metrics file already has a max_coverage_pct (the lot-size rule for all parcels).
GROUP3_FIELDS = [
    "flag_irregular_parcel",
    "flag_near_park",
    "flag_corner_parcel",
    "corner_angle",
    "flag_corner_irregular_parcel",
    "fema_flood_zone_flag",
    "neighborhood_design_overlay_flag",
    "coastal_flood_resiliency_overlay_flag",
    "zoning_description",
    "max_building_height_ft",
    "lot_area_gis_sf",
    "max_coverage_pct",
]
GROUP3_COVERAGE_RENAME = {"max_coverage_pct": "group3_max_coverage_pct"}

# Raw zoning fields to bring in from the zoning join.
ZONING_FIELDS = [
    "Zoning_Sub",
    "Subdistric",
    "Article",
    "Map_Number",
    "Unique_Cod",
    "Max_FAR",
    "Max_Height",
    "Front_Setb",
    "Side_Setba",
    "Rear_Setba",
]

# Schema names for the raw zoning fields.
SCHEMA_ZONING_RENAME = {
    "Unique_Cod": "zoning_id",
    "Zoning_Sub": "zoning",
    "Front_Setb": "min_front_setback_ft",
    "Rear_Setba": "min_rear_setback_ft",
    "Side_Setba": "min_side_setback_ft",
    "Max_FAR": "max_far",
}
RAW_ZONING_COLUMNS_TO_DROP = ["Subdistric", "Article", "Map_Number", "Max_Height", "Subdistr_1"]

# Coverage limits by lot size for the Greater Mattapan R1/R2 districts
# (Article 60): 60% under 5,000 sq ft, 50% at or above.
SMALL_LOT_AREA_SQFT = 5_000
SMALL_LOT_MAX_COVERAGE_PCT = 60.0
LARGE_LOT_MAX_COVERAGE_PCT = 50.0
ARTICLE_60_RESIDENTIAL = {"R1", "R2"}
# Squares + Streets (Article 26) districts. Their limits come from the group 3
# layer; they have not been checked against the zoning code.
SQUARES_AND_STREETS = {"S0", "S1", "S2", "S3", "S4"}

# The metrics script records attic and basement area only above this footprint.
ATTIC_MIN_FOOTPRINT_SQFT = 330

# Use codes that indicate a condominium (schema: property_is_condominium).
CONDO_USE_CODES = {"CC", "CD", "CM", "CP"}

# Pattern that pulls the zone code out of zoning_description, e.g. "(R2, Article 60)".
ZONE_PATTERN = r"\((?P<code>[A-Z0-9-]+),\s*Article\s*\d+\)"

# Columns from the sources that the final table does not keep.
UNUSED_COLUMNS = ["Index", "primary_bldg_land_use"]


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def default_paths(drive_root: Path) -> dict[str, Path]:
    data = Path(drive_root) / "11_458_ProjectFolder_2026" / "Data"
    return {
        "metrics": data / "group_2 outputs" / METRICS_FILENAME,
        "group3": data / "group3_WIP" / "Outputs" / "mattapan_group3_working.gpkg",
        "zoning_join": data / "group3_WIP" / "Outputs" / "mattapan_parcels_zoning_join.gpkg",
        "zoning": data / "processed files" / "zoning_mattapan.geojson",
        "parcels_raw": data / "processed files" / "parcels_2025_mattapan.geojson",
    }


def _check_unique(frame: pd.DataFrame, name: str) -> None:
    if not frame[PARCEL_ID].is_unique:
        raise ValueError(f"{name}: {PARCEL_ID} is not unique")


def _assert_same(first: pd.Series, second: pd.Series, name: str, atol: float = 1e-6) -> None:
    both_null = first.isna() & second.isna()
    equal = np.isclose(first, second, atol=atol) | both_null
    if not equal.all():
        raise ValueError(f"{name}: differs from parcel_area_sqft in {int((~equal).sum())} rows")


def _text(series: pd.Series) -> pd.Series:
    """Parcel source fields use empty strings for missing values; treat them as null."""
    cleaned = series.astype("string").str.strip()
    return cleaned.mask(cleaned.eq(""))


def _wkt_2249(geometries: gpd.GeoSeries) -> pd.Series:
    """Geometry as WKT in the project CRS (EPSG:2249)."""
    return pd.Series(geometries.to_crs(PROJECT_CRS).to_wkt().to_numpy(), index=geometries.index)


def yard_gap_report(parcels: gpd.GeoDataFrame) -> pd.DataFrame:
    """Split the yard-null parcels by cause, for review."""
    no_yard = parcels["front_yard_distance_ft"].isna()
    has_building = parcels["count_blds"].fillna(0) > 0
    rows = [
        ("no yard, no buildings", int((no_yard & ~has_building).sum())),
        ("no yard, has buildings (no front edge or not rectangular)",
         int((no_yard & has_building).sum())),
        ("yard present", int((~no_yard).sum())),
    ]
    return pd.DataFrame(rows, columns=["cause", "parcels"])


def check_result(parcels: gpd.GeoDataFrame) -> None:
    if not parcels[PARCEL_ID].is_unique:
        raise AssertionError("MAP_PAR_ID is not unique")
    leftovers = [c for c in parcels.columns if c.endswith(("_x", "_y"))]
    if leftovers:
        raise AssertionError(f"Merge suffix columns remain: {leftovers}")


# ---------------------------------------------------------------------------
# Stage 1: select parcels
# ---------------------------------------------------------------------------

def filter_to_zoning(
    parcels: gpd.GeoDataFrame,
    zoning: gpd.GeoDataFrame,
) -> gpd.GeoDataFrame:
    """Keep parcels whose representative point is inside a zoning polygon."""
    zoning = zoning.to_crs(parcels.crs)
    # Repair invalid polygons first; an invalid polygon can make the union fail
    # or silently drop parcels.
    zoning_geometries = [make_valid(geometry) for geometry in zoning.geometry.values]
    zoning_area = shapely.union_all(zoning_geometries)
    inside = parcels.geometry.representative_point().within(zoning_area)
    return parcels.loc[inside].copy()


# ---------------------------------------------------------------------------
# Stage 2: join sources
# ---------------------------------------------------------------------------

def join_group3_and_zoning(
    metrics: gpd.GeoDataFrame,
    group3: pd.DataFrame,
    zoning_join: pd.DataFrame,
) -> gpd.GeoDataFrame:
    """Left-join the group 3 flags and the zoning attributes onto the metrics."""
    _check_unique(metrics, "metrics")
    _check_unique(group3, "group3")
    _check_unique(zoning_join, "zoning join")

    missing_group3 = [c for c in GROUP3_FIELDS if c not in group3.columns]
    missing_zoning = [c for c in ZONING_FIELDS if c not in zoning_join.columns]
    if missing_group3 or missing_zoning:
        raise ValueError(
            f"Missing fields. group3: {missing_group3}; zoning join: {missing_zoning}"
        )

    group3_part = group3[[PARCEL_ID] + GROUP3_FIELDS].rename(columns=GROUP3_COVERAGE_RENAME)
    zoning_part = zoning_join[[PARCEL_ID] + ZONING_FIELDS]

    joined = metrics.merge(
        group3_part, on=PARCEL_ID, how="left", validate="one_to_one", indicator="group3_join"
    )
    joined = joined.merge(zoning_part, on=PARCEL_ID, how="left", validate="one_to_one")
    return joined


def check_joins_complete(parcels: gpd.GeoDataFrame) -> gpd.GeoDataFrame:
    """Every parcel that reached this point must have a group 3 record."""
    unmatched = parcels["group3_join"].ne("both")
    if unmatched.any():
        raise ValueError(
            f"{int(unmatched.sum())} parcels inside the zoning layer have no group 3 record"
        )
    return parcels.drop(columns="group3_join")


def join_parcel_fields(
    parcels: gpd.GeoDataFrame,
    parcel_fields_path: Path,
    yard_lines_path: Path,
    building_lines_path: Path,
) -> gpd.GeoDataFrame:
    """
    Join the geometry fields written by the pipeline. Lines and the centroid are
    stored as WKT in EPSG:2249; centroid lat/lon are WGS84.
    """
    points = gpd.read_file(parcel_fields_path)
    _check_unique(points, "parcel fields")
    fields = pd.DataFrame({
        "MAP_PAR_ID": points["MAP_PAR_ID"].astype(str).to_numpy(),
        "geometry_props_centroid": _wkt_2249(points.geometry).to_numpy(),
        "geometry_props_centroid_lat": points["geometry_props_centroid_lat"].to_numpy(),
        "geometry_props_centroid_lon": points["geometry_props_centroid_lon"].to_numpy(),
        "lot_depth_ft": points["lot_depth_ft"].to_numpy(),
        "lot_frontage_ft": points["lot_frontage_ft"].to_numpy(),
        "lot_dimension_method": points["lot_dimension_method"].to_numpy(),
    })

    yards = gpd.read_file(yard_lines_path)
    yards["MAP_PAR_ID"] = yards["MAP_PAR_ID"].astype(str)
    yards["wkt"] = _wkt_2249(yards.geometry).to_numpy()
    yard_wide = yards.pivot(index="MAP_PAR_ID", columns="yard", values="wkt")
    yard_wide = pd.DataFrame({
        "geometry_front_yard_dist_line": yard_wide.get("front"),
        "geometry_rear_yard_dist_line": yard_wide.get("rear"),
    }).reset_index()

    building = gpd.read_file(building_lines_path)
    building["MAP_PAR_ID"] = building["MAP_PAR_ID"].astype(str)
    building["wkt"] = _wkt_2249(building.geometry).to_numpy()
    building_wide = building.pivot(index="MAP_PAR_ID", columns="dimension", values="wkt")
    building_wide = pd.DataFrame({
        "geometry_blds_depth_line": building_wide.get("depth"),
        "geometry_blds_width_line": building_wide.get("width"),
    }).reset_index()

    parcels = parcels.copy()
    parcels["MAP_PAR_ID"] = parcels["MAP_PAR_ID"].astype(str)
    joined = parcels.merge(fields, on="MAP_PAR_ID", how="left", validate="one_to_one",
                           indicator="fields_join")
    unmatched = joined["fields_join"].ne("both")
    if unmatched.any():
        raise ValueError(f"{int(unmatched.sum())} parcels have no parcel-field record")
    joined = joined.drop(columns="fields_join")
    joined = joined.merge(yard_wide, on="MAP_PAR_ID", how="left", validate="one_to_one")
    joined = joined.merge(building_wide, on="MAP_PAR_ID", how="left", validate="one_to_one")
    return joined


def add_address_fields(parcels: gpd.GeoDataFrame, parcels_raw: gpd.GeoDataFrame) -> gpd.GeoDataFrame:
    """
    Address fields from the parcel source (schema: address, saddno, saddstr, scity).
    saddno combines ST_NUM and ST_NUM2 as "NUM-NUM2" when both exist.
    """
    raw = pd.DataFrame({
        "MAP_PAR_ID": parcels_raw["MAP_PAR_ID"].astype(str).to_numpy(),
        "num": _text(parcels_raw["ST_NUM"]).to_numpy(),
        "num2": _text(parcels_raw["ST_NUM2"]).to_numpy(),
        "name": _text(parcels_raw["ST_NAME"]).to_numpy(),
        "unit": _text(parcels_raw["UNIT_NUM"]).to_numpy(),
    })
    raw["saddno"] = [
        (f"{n}-{n2}" if pd.notna(n) and pd.notna(n2) else n if pd.notna(n) else None)
        for n, n2 in zip(raw["num"], raw["num2"])
    ]
    raw["address"] = [
        " ".join(part for part in [no, name, (f"UNIT {unit}" if pd.notna(unit) else None)]
                 if part is not None and pd.notna(part))
        or None
        for no, name, unit in zip(raw["saddno"], raw["name"], raw["unit"])
    ]
    raw["saddstr"] = raw["name"]
    raw["scity"] = "Boston"  # schema note: all parcels should read Boston
    fields = raw[["MAP_PAR_ID", "address", "saddno", "saddstr", "scity"]]
    parcels = parcels.copy()
    parcels["MAP_PAR_ID"] = parcels["MAP_PAR_ID"].astype(str)
    return parcels.merge(fields, on="MAP_PAR_ID", how="left", validate="one_to_one")


def add_condo_candidate(parcels: gpd.GeoDataFrame, parcels_raw: gpd.GeoDataFrame) -> gpd.GeoDataFrame:
    """
    property_is_condominium, as a candidate from the parcel use code (LU in
    CONDO_USE_CODES). The schema asks for this to be confirmed with the user.
    """
    use_codes = pd.Series(
        _text(parcels_raw["LU"]).to_numpy(),
        index=parcels_raw["MAP_PAR_ID"].astype(str).to_numpy(),
    )
    is_condo = use_codes.isin(CONDO_USE_CODES)
    parcels = parcels.copy()
    # Parcels with no source record are not condominiums.
    condo = parcels["MAP_PAR_ID"].astype(str).map(is_condo).fillna(False)
    parcels["property_is_condominium"] = condo.astype(bool)
    return parcels


# ---------------------------------------------------------------------------
# Stage 3: clean columns
# ---------------------------------------------------------------------------

def drop_duplicate_columns(parcels: gpd.GeoDataFrame) -> gpd.GeoDataFrame:
    """
    Keep one lot-area column (lot_area_sqft) and drop the constant height column.
    The duplicate copies are checked to agree first.
    """
    parcels = parcels.copy()
    # parcel_area is the cleaned-parcel copy; lot_area_gis_sf is rounded to 0.1 sq ft.
    _assert_same(parcels["parcel_area"], parcels["parcel_area_sqft"], "parcel_area")
    _assert_same(
        parcels["lot_area_gis_sf"], parcels["parcel_area_sqft"], "lot_area_gis_sf", atol=0.06
    )
    parcels = parcels.drop(columns=["parcel_area", "lot_area_gis_sf"]).rename(
        columns={"parcel_area_sqft": "lot_area_sqft"}
    )
    # max_height_ft is a constant 40 for every parcel; max_building_height_ft
    # comes from zoning.
    return parcels.drop(columns=["max_height_ft"])


def drop_unused_columns(parcels: gpd.GeoDataFrame) -> gpd.GeoDataFrame:
    return parcels.drop(columns=[c for c in UNUSED_COLUMNS if c in parcels.columns])


# ---------------------------------------------------------------------------
# Stage 4: zoning
# ---------------------------------------------------------------------------

def add_zoning_code(parcels: gpd.GeoDataFrame) -> gpd.GeoDataFrame:
    parcels = parcels.copy()
    parcels["zoning_code"] = parcels["zoning_description"].str.extract(
        ZONE_PATTERN
    )["code"]
    return parcels


def add_schema_zoning(parcels: gpd.GeoDataFrame) -> gpd.GeoDataFrame:
    """Rename the raw zoning fields to schema names and drop the rest."""
    parcels = parcels.rename(columns=SCHEMA_ZONING_RENAME)
    parcels = parcels.drop(columns=[c for c in RAW_ZONING_COLUMNS_TO_DROP if c in parcels.columns])
    # No source in the data for the number of floors; the schema says it may be
    # hard-coded per zone from the code. Left empty until that table exists.
    parcels["max_total_floors"] = np.nan
    return parcels


def rebuild_coverage(parcels: gpd.GeoDataFrame) -> gpd.GeoDataFrame:
    """
    Rebuild max_coverage_pct by district and recompute the fields that depend
    on it. Districts with no known limit (CF, MFR, OS and unzoned parcels) stay
    null.
    """
    parcels = parcels.copy()
    code = parcels["zoning_code"]
    area = parcels["lot_area_sqft"]

    maximum = pd.Series(np.nan, index=parcels.index, dtype="float64")
    source = pd.Series(None, index=parcels.index, dtype="object")

    residential = code.isin(ARTICLE_60_RESIDENTIAL)
    maximum[residential] = np.where(
        area[residential] < SMALL_LOT_AREA_SQFT,
        SMALL_LOT_MAX_COVERAGE_PCT,
        LARGE_LOT_MAX_COVERAGE_PCT,
    )
    source[residential] = "article_60_lot_size_rule"

    squares = code.isin(SQUARES_AND_STREETS)
    maximum[squares] = parcels.loc[squares, "group3_max_coverage_pct"]
    source[squares & maximum.notna()] = "group3_article_26_unverified"

    parcels["max_coverage_pct"] = maximum
    parcels["max_coverage_source"] = source
    parcels = parcels.drop(columns=["group3_max_coverage_pct"])

    parcels["available_coverage_pct"] = (
        maximum - parcels["coverage_pct"]
    ).clip(lower=0)
    parcels["extra_lot_coverage_area_sqft"] = (
        area * parcels["available_coverage_pct"] / 100
    )
    return parcels


# ---------------------------------------------------------------------------
# Stage 5: building-derived fields
# ---------------------------------------------------------------------------

def fill_attic_basement(parcels: gpd.GeoDataFrame) -> gpd.GeoDataFrame:
    """
    The schema estimates attic and basement area as the primary footprint, for
    footprints over 330 sq ft (the metrics script's rule). Fill the gaps only
    where that applies.
    """
    parcels = parcels.copy()
    footprint = parcels["primary_bldg_footprint_sqft"]
    eligible = footprint.gt(ATTIC_MIN_FOOTPRINT_SQFT)
    for column in ["attic_area_sqft", "basement_area_sqft"]:
        parcels[column] = parcels[column].fillna(footprint.where(eligible))
    return parcels


# ---------------------------------------------------------------------------
# Stage 6: derived dimensions
# ---------------------------------------------------------------------------

def add_derived_dimensions(parcels: gpd.GeoDataFrame) -> gpd.GeoDataFrame:
    """
    lot_width_ft: lot area divided by lot depth (schema).
    fire_travel_dist_ft: front yard distance plus the primary building's depth,
    the length along the front-to-back direction (schema).
    """
    parcels = parcels.copy()
    parcels["lot_width_ft"] = parcels["lot_area_sqft"] / parcels["lot_depth_ft"]
    parcels["fire_travel_dist_ft"] = (
        parcels["front_yard_distance_ft"] + parcels["primary_bldg_depth_ft"]
    )
    return parcels


# ---------------------------------------------------------------------------
# Build and write
# ---------------------------------------------------------------------------

def build_clean_parcels(
    metrics_path: Path,
    group3_path: Path,
    zoning_join_path: Path,
    zoning_path: Path,
    parcels_raw_path: Path,
    parcel_fields_path: Path,
    yard_lines_path: Path,
    building_lines_path: Path,
) -> gpd.GeoDataFrame:
    metrics = gpd.read_file(metrics_path, layer=METRICS_LAYER)
    group3 = gpd.read_file(group3_path, layer=GROUP3_LAYER).drop(columns="geometry")
    zoning_join = gpd.read_file(zoning_join_path, layer=ZONING_JOIN_LAYER).drop(columns="geometry")
    zoning = gpd.read_file(zoning_path)
    parcels_raw = gpd.read_file(parcels_raw_path).drop(columns="geometry")
    print(f"Read {len(metrics)} parcels from {metrics_path.name}")

    # Stage 1
    parcels = filter_to_zoning(metrics, zoning)
    print(
        f"Kept {len(parcels)} parcels inside the zoning polygons; "
        f"dropped {len(metrics) - len(parcels)}"
    )

    # Stage 2
    parcels = join_group3_and_zoning(parcels, group3, zoning_join)
    parcels = check_joins_complete(parcels)
    parcels = join_parcel_fields(parcels, parcel_fields_path, yard_lines_path, building_lines_path)
    parcels = add_address_fields(parcels, parcels_raw)
    parcels = add_condo_candidate(parcels, parcels_raw)

    # Stage 3
    parcels = drop_duplicate_columns(parcels)
    parcels = drop_unused_columns(parcels)

    # Stage 4
    parcels = add_zoning_code(parcels)
    parcels = add_schema_zoning(parcels)
    parcels = rebuild_coverage(parcels)

    # Stage 5
    parcels = fill_attic_basement(parcels)

    # Stage 6
    parcels = add_derived_dimensions(parcels)

    check_result(parcels)
    return parcels


def main(
    metrics_path: Path,
    group3_path: Path,
    zoning_join_path: Path,
    zoning_path: Path,
    parcels_raw_path: Path,
    parcel_fields_path: Path,
    yard_lines_path: Path,
    building_lines_path: Path,
    output_path: Path,
) -> gpd.GeoDataFrame:
    output_path = Path(output_path).expanduser()
    parcels = build_clean_parcels(
        Path(metrics_path), Path(group3_path), Path(zoning_join_path), Path(zoning_path),
        Path(parcels_raw_path), Path(parcel_fields_path),
        Path(yard_lines_path), Path(building_lines_path),
    )

    output_path.parent.mkdir(parents=True, exist_ok=True)
    parcels.to_file(output_path, layer=OUTPUT_LAYER, driver="GPKG")

    print(f"Wrote {len(parcels)} parcels, {len(parcels.columns)} columns: {output_path}")
    nulls = parcels.drop(columns="geometry").isna().sum()
    print("Columns with nulls:")
    print(nulls[nulls > 0].to_string())
    print("Yard gaps:")
    print(yard_gap_report(parcels).to_string(index=False))
    print("Max coverage by source:")
    print(parcels["max_coverage_source"].value_counts(dropna=False).to_string())
    return parcels


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--google-drive", action="store_true",
                        help="Use the default Drive locations for the inputs.")
    parser.add_argument("--metrics", type=Path, help="Path to the group 2 metrics GeoPackage")
    parser.add_argument("--group3", type=Path, help="Path to mattapan_group3_working.gpkg")
    parser.add_argument("--zoning-join", type=Path, help="Path to mattapan_parcels_zoning_join.gpkg")
    parser.add_argument("--zoning", type=Path, help="Path to zoning_mattapan.geojson")
    parser.add_argument("--parcels-raw", type=Path, help="Path to parcels_2025_mattapan.geojson")
    parser.add_argument("--parcel-fields", type=Path, default=DEFAULT_PARCEL_FIELDS,
                        help="parcel_fields.geojson from main.py (default: outputs/parcel_fields.geojson)")
    parser.add_argument("--yard-lines", type=Path, default=DEFAULT_YARD_LINES,
                        help="yard_lines.geojson from main.py (default: outputs/yard_lines.geojson)")
    parser.add_argument("--building-lines", type=Path, default=DEFAULT_BUILDING_LINES,
                        help="primary_building_lines.geojson from main.py")
    parser.add_argument("--out", type=Path,
                        default=Path("outputs/combined_parcels_clean.gpkg"),
                        help="Output GeoPackage (default: outputs/combined_parcels_clean.gpkg)")
    return parser.parse_args()


if __name__ == "__main__":
    arguments = _parse_args()
    defaults = default_paths(find_google_drive()) if arguments.google_drive else {}
    paths = {
        "metrics": arguments.metrics or defaults.get("metrics"),
        "group3": arguments.group3 or defaults.get("group3"),
        "zoning_join": arguments.zoning_join or defaults.get("zoning_join"),
        "zoning": arguments.zoning or defaults.get("zoning"),
        "parcels_raw": arguments.parcels_raw or defaults.get("parcels_raw"),
    }
    if any(value is None for value in paths.values()):
        raise SystemExit(
            "Pass --google-drive, or all of --metrics, --group3, --zoning-join, "
            "--zoning and --parcels-raw."
        )
    main(
        paths["metrics"], paths["group3"], paths["zoning_join"], paths["zoning"],
        paths["parcels_raw"], arguments.parcel_fields, arguments.yard_lines,
        arguments.building_lines, arguments.out,
    )
