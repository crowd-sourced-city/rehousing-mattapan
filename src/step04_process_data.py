import geopandas as gpd
import numpy as np
import pandas as pd
from shapely.geometry import LineString
from shapely.ops import nearest_points, unary_union

# Every street-type spelling seen in the parcel and street data, mapped to the
# form used in the streets layer. Parcel names use the short forms (AV, HW,
# CI, TE, PK, LA); the streets layer uses AVE, HWY, CIR, TER, PARK, LN.
STREET_TYPE_ALIASES = {
    "ST": "ST", "STREET": "ST",
    "RD": "RD", "ROAD": "RD",
    "AV": "AVE", "AVE": "AVE", "AVENUE": "AVE",
    "TE": "TER", "TER": "TER", "TERRACE": "TER",
    "DR": "DR", "DRIVE": "DR",
    "HW": "HWY", "HWY": "HWY", "HIGHWAY": "HWY",
    "CI": "CIR", "CIR": "CIR", "CIRCLE": "CIR",
    "PK": "PARK", "PARK": "PARK",
    "LA": "LN", "LN": "LN", "LANE": "LN",
    "CT": "CT", "COURT": "CT",
    "PL": "PL", "PLACE": "PL",
    "PKWY": "PKWY", "PARKWAY": "PKWY",
    "SQ": "SQ", "SQUARE": "SQ",
    "BLVD": "BLVD", "BOULEVARD": "BLVD",
    "WAY": "WAY",
}
DIRECTIONS = {"N", "S", "E", "W", "NE", "NW", "SE", "SW"}

def decompose_parcel_edges(
    parcels_gdf: gpd.GeoDataFrame,
) -> gpd.GeoDataFrame:
    """Turn each parcel's minimum rotated rectangle into four line segments."""
    records = []
    for _, parcel in parcels_gdf.iterrows():
        geometry = parcel.geometry
        if geometry is None or geometry.is_empty:
            continue

        rectangle = geometry.minimum_rotated_rectangle
        if rectangle.geom_type != "Polygon":
            continue

        coordinates = list(rectangle.exterior.coords)
        for edge_num in range(4):
            edge = LineString([coordinates[edge_num], coordinates[edge_num + 1]])
            records.append({
                "MAP_PAR_ID": parcel["MAP_PAR_ID"],
                "edge_num": edge_num,
                "edge_length": edge.length,
                "geometry": edge,
            })

    return gpd.GeoDataFrame(
        records,
        columns=["MAP_PAR_ID", "edge_num", "edge_length", "geometry"],
        geometry="geometry",
        crs=parcels_gdf.crs,
    )


def parse_street_name(name: object) -> tuple[str, str]:
    """
    Split a street name into (direction, core name).

    "W Selden ST" -> ("W", "SELDEN"); "Blue Hill AV" -> ("", "BLUE HILL").
    The street type is dropped because the streets layer is matched on name and
    direction only (its ST_TYPE is not reliable for parcel names).
    """
    if name is None or pd.isna(name):
        return "", ""
    parts = str(name).strip().upper().replace(".", "").split()
    direction = ""
    if len(parts) > 1 and parts[0] in DIRECTIONS:
        direction = parts.pop(0)
    if len(parts) > 1 and parts[-1] in STREET_TYPE_ALIASES:
        parts.pop()
    return direction, " ".join(parts)


def street_match_key(name: object, pre_direction: object = None) -> str:
    """
    Key used to match a parcel's street to the streets layer. The streets layer
    stores its direction in PRE_DIR, so that is combined with the name.
    """
    direction, core = parse_street_name(name)
    if pre_direction is not None and not pd.isna(pre_direction):
        direction = str(pre_direction).strip().upper()
    return f"{direction} {core}".strip()

def classify_parcel_edges(
    parcel_edges_gdf: gpd.GeoDataFrame,
    parcels_gdf: gpd.GeoDataFrame,
    streets_gdf: gpd.GeoDataFrame,
) -> gpd.GeoDataFrame:
    """
    Classify the parcel edge nearest and parallel to its named street as front.
    The opposite edge is back; the remaining edges are sides.
    """
    required_parcel_columns = {"MAP_PAR_ID", "ST_NAME"}
    required_edge_columns = {"MAP_PAR_ID", "edge_num", "geometry"}
    required_street_columns = {"ST_NAME", "geometry"}
    if missing := required_parcel_columns - set(parcels_gdf.columns):
        raise ValueError(f"Parcel data is missing columns: {sorted(missing)}")
    if missing := required_edge_columns - set(parcel_edges_gdf.columns):
        raise ValueError(f"Parcel edge data is missing columns: {sorted(missing)}")
    if missing := required_street_columns - set(streets_gdf.columns):
        raise ValueError(f"Street data is missing columns: {sorted(missing)}")

    if parcel_edges_gdf.crs != streets_gdf.crs:
        streets_gdf = streets_gdf.to_crs(parcel_edges_gdf.crs)

    pre_directions = (
        streets_gdf["PRE_DIR"]
        if "PRE_DIR" in streets_gdf.columns
        else pd.Series(None, index=streets_gdf.index, dtype=object)
    )
    street_keys = pd.Series(
        [
            street_match_key(name, direction)
            for name, direction in zip(streets_gdf["ST_NAME"], pre_directions)
        ],
        index=streets_gdf.index,
    )
    parcel_street_names = parcels_gdf.set_index("MAP_PAR_ID")["ST_NAME"].to_dict()
    results = []

    def line_parts(geometry):
        if geometry is None or geometry.is_empty:
            return []
        if geometry.geom_type == "LineString":
            return [geometry]
        if geometry.geom_type in {"MultiLineString", "GeometryCollection"}:
            return [
                line
                for part in geometry.geoms
                for line in line_parts(part)
            ]
        return []

    def parallel_alignment(edge, street):
        edge_start, edge_end = edge.coords[0], edge.coords[-1]
        edge_x = edge_end[0] - edge_start[0]
        edge_y = edge_end[1] - edge_start[1]
        edge_length = np.hypot(edge_x, edge_y)
        if edge_length == 0:
            return 0.0

        midpoint = edge.interpolate(0.5, normalized=True)
        projected_distance = street.project(midpoint)
        delta = min(5, street.length / 2)
        if delta <= 0:
            return 0.0

        point_start = street.interpolate(max(0, projected_distance - delta))
        point_end = street.interpolate(min(street.length, projected_distance + delta))
        street_x = point_end.x - point_start.x
        street_y = point_end.y - point_start.y
        street_length = np.hypot(street_x, street_y)
        if street_length == 0:
            return 0.0
        return abs(
            (edge_x * street_x + edge_y * street_y)
            / (edge_length * street_length)
        )

    for parcel_id, edges in parcel_edges_gdf.groupby("MAP_PAR_ID"):
        parcel_key = street_match_key(parcel_street_names.get(parcel_id))
        matching_streets = streets_gdf.loc[
            street_keys.eq(parcel_key) & street_keys.ne("")
        ]
        street_lines = [
            line
            for geometry in matching_streets.geometry
            for line in line_parts(geometry)
        ]

        edge_scores = []
        for index, edge_row in edges.iterrows():
            best_score = float("inf")
            for street in street_lines:
                distance = edge_row.geometry.distance(street)
                alignment = parallel_alignment(edge_row.geometry, street)
                if distance <= 100 and alignment >= 0.7:
                    best_score = min(best_score, distance + (1 - alignment) * 20)
            edge_scores.append((index, best_score))

        valid_scores = [
            (index, score)
            for index, score in edge_scores
            if score != float("inf")
        ]
        if not valid_scores:
            for _, row in edges.iterrows():
                results.append({
                    **row.drop(labels="geometry").to_dict(),
                    "edge_type": "unknown",
                    "geometry": row.geometry,
                })
            continue

        front_index, _ = min(valid_scores, key=lambda item: item[1])
        front_edge_num = edges.loc[front_index, "edge_num"]
        back_edge_num = (front_edge_num + 2) % 4
        for index, row in edges.iterrows():
            edge_num = row["edge_num"]
            if index == front_index:
                edge_type = "front"
            elif edge_num == back_edge_num:
                edge_type = "back"
            elif edge_num == (front_edge_num + 1) % 4:
                edge_type = "side_1"
            else:
                edge_type = "side_2"
            results.append({
                **row.drop(labels="geometry").to_dict(),
                "edge_type": edge_type,
                "geometry": row.geometry,
            })

    columns = [column for column in parcel_edges_gdf.columns if column != "geometry"]
    columns.extend(["edge_type", "geometry"])
    return gpd.GeoDataFrame(
        results,
        columns=columns,
        geometry="geometry",
        crs=parcel_edges_gdf.crs,
    )


def primary_buildings_by_parcel(
    buildings_primary: gpd.GeoDataFrame,
    parcels_gdf: gpd.GeoDataFrame,
) -> tuple[dict[object, object], int, int]:
    """
    Assign primary building footprints to parcels by representative point.
    Buildings that match no parcel or multiple parcels are not assigned.
    """
    if buildings_primary.empty:
        return {}, 0, 0

    points = gpd.GeoDataFrame(
        geometry=buildings_primary.geometry.representative_point(),
        index=buildings_primary.index,
        crs=buildings_primary.crs,
    )
    hits = gpd.sjoin(
        points,
        parcels_gdf[["MAP_PAR_ID", "geometry"]],
        how="inner",
        predicate="within",
    )
    parcels_per_building = hits.groupby(level=0)["MAP_PAR_ID"].agg(list)
    unmatched = len(buildings_primary) - len(parcels_per_building)
    ambiguous = int((parcels_per_building.str.len() > 1).sum())
    single = parcels_per_building[parcels_per_building.str.len() == 1].str[0]

    building_by_parcel = {}
    for parcel_id, indexes in single.groupby(single).groups.items():
        building_by_parcel[parcel_id] = unary_union(
            buildings_primary.geometry.loc[list(indexes)].values
        )
    return building_by_parcel, unmatched, ambiguous


def create_building_edges(
    buildings_gdf: gpd.GeoDataFrame,
    parcels_gdf: gpd.GeoDataFrame,
) -> gpd.GeoDataFrame:
    """Return primary building footprint boundaries associated with parcels."""
    if "is_primary_structure" not in buildings_gdf.columns:
        raise ValueError("Building data is missing column: is_primary_structure")

    primary = buildings_gdf.loc[
        buildings_gdf["is_primary_structure"] == 1
    ].reset_index(drop=True)
    building_by_parcel, _, _ = primary_buildings_by_parcel(primary, parcels_gdf)
    records = [
        {"MAP_PAR_ID": parcel_id, "geometry": geometry.boundary}
        for parcel_id, geometry in building_by_parcel.items()
    ]
    return gpd.GeoDataFrame(
        records,
        columns=["MAP_PAR_ID", "geometry"],
        geometry="geometry",
        crs=parcels_gdf.crs,
    )


def measure_primary_building_distances(
    edges_gdf: gpd.GeoDataFrame,
    buildings_gdf: gpd.GeoDataFrame,
    parcels_gdf: gpd.GeoDataFrame,
) -> gpd.GeoDataFrame:
    """Measure shortest distances from each primary building to each parcel edge."""
    if edges_gdf.crs != buildings_gdf.crs or edges_gdf.crs != parcels_gdf.crs:
        raise ValueError("edges, buildings and parcels must share a CRS")
    if "is_primary_structure" not in buildings_gdf.columns:
        raise ValueError("Building data is missing column: is_primary_structure")

    primary = buildings_gdf.loc[
        buildings_gdf["is_primary_structure"] == 1
    ].reset_index(drop=True)
    building_by_parcel, unmatched, ambiguous = primary_buildings_by_parcel(
        primary, parcels_gdf
    )
    print(f"Primary buildings assigned to parcels: {len(building_by_parcel)}")
    print(
        f"Primary buildings: {unmatched} in no parcel, "
        f"{ambiguous} in more than one (dropped)"
    )

    records = []
    for parcel_id, edges in edges_gdf.groupby("MAP_PAR_ID"):
        building = building_by_parcel.get(parcel_id)
        for _, edge in edges.iterrows():
            base = {
                "MAP_PAR_ID": parcel_id,
                "edge_num": edge["edge_num"],
                "yard": edge["edge_type"],
            }
            if building is None:
                records.append({
                    **base,
                    "distance_ft": float("nan"),
                    "has_primary_building": False,
                    "geometry": LineString(),
                })
                continue

            building_point, edge_point = nearest_points(building, edge.geometry)
            connector = LineString([
                (building_point.x, building_point.y),
                (edge_point.x, edge_point.y),
            ])
            records.append({
                **base,
                "distance_ft": connector.length,
                "has_primary_building": True,
                "geometry": connector,
            })

    return gpd.GeoDataFrame(
        records,
        columns=[
            "MAP_PAR_ID", "edge_num", "yard", "distance_ft",
            "has_primary_building", "geometry",
        ],
        geometry="geometry",
        crs=edges_gdf.crs,
    )


# ---------------------------------------------------------------------------
# Schema fields: parcel and primary-building geometry
# ---------------------------------------------------------------------------

PARALLEL_THRESHOLD = np.sqrt(0.5)  # cos(45 degrees): a side this close to the front counts as parallel


def front_unit_vectors(parcel_edges_gdf: gpd.GeoDataFrame) -> dict:
    """Unit vector along each parcel's front edge (first to last vertex)."""
    front = parcel_edges_gdf.loc[parcel_edges_gdf["edge_type"] == "front"]
    front = front.drop_duplicates("MAP_PAR_ID")
    vectors = {}
    for parcel_id, geometry in zip(front["MAP_PAR_ID"], front.geometry):
        start = np.array(geometry.coords[0][:2])
        end = np.array(geometry.coords[-1][:2])
        length = np.linalg.norm(end - start)
        if length > 0:
            vectors[parcel_id] = (end - start) / length
    return vectors


def lot_dimensions(parcel_edges_gdf: gpd.GeoDataFrame) -> pd.DataFrame:
    """
    Lot depth and frontage from each parcel's minimum rotated rectangle.

    lot_frontage_ft: length of the front edge.
    lot_depth_ft:    length of a side perpendicular to the front edge (the
                     side_1 edge), i.e. the distance from front to back line.
    Parcels with no front edge use the longer of the two side lengths as depth,
    and frontage is null. lot_dimension_method records which rule applied.
    """
    records = []
    for parcel_id, group in parcel_edges_gdf.groupby("MAP_PAR_ID"):
        by_type = dict(zip(group["edge_type"], group["edge_length"]))
        by_number = dict(zip(group["edge_num"], group["edge_length"]))
        if "front" in by_type:
            records.append({
                "MAP_PAR_ID": parcel_id,
                "lot_depth_ft": by_type.get("side_1", np.nan),
                "lot_frontage_ft": by_type["front"],
                "lot_dimension_method": "front_edge",
            })
        else:
            records.append({
                "MAP_PAR_ID": parcel_id,
                "lot_depth_ft": max(by_number.get(0, np.nan), by_number.get(1, np.nan)),
                "lot_frontage_ft": np.nan,
                "lot_dimension_method": "longest_side_no_front_edge",
            })
    return pd.DataFrame(records)


def parcel_fields(
    parcels_gdf: gpd.GeoDataFrame,
    parcel_edges_gdf: gpd.GeoDataFrame,
) -> gpd.GeoDataFrame:
    """
    One point per parcel (point on surface, EPSG:2249) with the WGS84 centroid
    coordinates and the lot depth and frontage as attributes.
    """
    points = gpd.GeoDataFrame(
        {"MAP_PAR_ID": parcels_gdf["MAP_PAR_ID"].to_numpy()},
        geometry=parcels_gdf.geometry.representative_point().values,
        crs=parcels_gdf.crs,
    )
    wgs84 = points.to_crs(4326)
    points["geometry_props_centroid_lat"] = wgs84.geometry.y.to_numpy()
    points["geometry_props_centroid_lon"] = wgs84.geometry.x.to_numpy()
    return points.merge(
        lot_dimensions(parcel_edges_gdf), on="MAP_PAR_ID", how="left", validate="one_to_one"
    )


def yard_lines(yard_distances_gdf: gpd.GeoDataFrame) -> gpd.GeoDataFrame:
    """
    Front and rear yard distance lines (EPSG:2249) for parcels with a primary
    building. yard is 'front' or 'rear'.
    """
    rows = yard_distances_gdf.loc[
        yard_distances_gdf["has_primary_building"].astype(bool)
        & yard_distances_gdf["yard"].isin(["front", "back"])
    ]
    result = gpd.GeoDataFrame(
        {
            "MAP_PAR_ID": rows["MAP_PAR_ID"].to_numpy(),
            "yard": rows["yard"].replace({"back": "rear"}).to_numpy(),
            "distance_ft": rows["distance_ft"].to_numpy(),
        },
        geometry=rows.geometry.values,
        crs=yard_distances_gdf.crs,
    )
    return result.reset_index(drop=True)


def primary_building_lines(
    buildings_gdf: gpd.GeoDataFrame,
    parcels_gdf: gpd.GeoDataFrame,
    parcel_edges_gdf: gpd.GeoDataFrame,
) -> gpd.GeoDataFrame:
    """
    Depth and width lines (EPSG:2249) for each parcel's primary building.

    Same rules as the yard stage: only primary structures are used, and each is
    assigned to the parcel containing its representative point. A parcel with
    several assigned primary buildings uses the largest footprint.

    The footprint's minimum rotated rectangle is oriented to the parcel's front
    edge. The depth line joins the midpoints of the two sides parallel to the
    front, so its length is the depth (the side perpendicular to the front). The
    width line joins the midpoints of the other two sides.
    """
    buildings = buildings_gdf.reset_index(drop=True)
    primary = buildings.loc[buildings["is_primary_structure"].eq(1)]
    points = gpd.GeoDataFrame(
        geometry=primary.geometry.representative_point(),
        index=primary.index,
        crs=buildings.crs,
    )
    hits = gpd.sjoin(
        points,
        parcels_gdf[["MAP_PAR_ID", "geometry"]],
        how="inner",
        predicate="within",
    )
    parcels_per_building = hits.groupby(level=0)["MAP_PAR_ID"].agg(list)
    single = parcels_per_building[parcels_per_building.str.len() == 1].str[0]
    assigned = pd.DataFrame({"building_id": single.index, "MAP_PAR_ID": single.to_numpy()})
    assigned["footprint_sqft"] = buildings.geometry.loc[assigned["building_id"]].area.to_numpy()
    chosen = assigned.sort_values("footprint_sqft", ascending=False).drop_duplicates("MAP_PAR_ID")

    fronts = front_unit_vectors(parcel_edges_gdf)
    columns = ["MAP_PAR_ID", "dimension", "length_ft", "dimension_method", "geometry"]
    records = []
    for parcel_id, building_id in zip(chosen["MAP_PAR_ID"], chosen["building_id"]):
        rectangle = buildings.geometry.loc[building_id].minimum_rotated_rectangle
        corners = np.array(rectangle.exterior.coords)[:4]
        sides = [corners[(i + 1) % 4] - corners[i] for i in range(4)]
        lengths = [np.linalg.norm(side) for side in sides]
        midpoints = [(corners[i] + corners[(i + 1) % 4]) / 2 for i in range(4)]

        front = fronts.get(parcel_id)
        if front is not None:
            # Sides 0 and 2 are one opposite pair, sides 1 and 3 the other.
            direction = sides[0] / lengths[0]
            width_pair = 0 if abs(np.dot(direction, front)) >= PARALLEL_THRESHOLD else 1
            method = "front_edge"
        else:
            width_pair = 0 if lengths[0] <= lengths[1] else 1
            method = "longest_side_no_front_edge"
        depth_pair = 1 - width_pair

        depth_line = LineString([tuple(midpoints[width_pair]), tuple(midpoints[width_pair + 2])])
        width_line = LineString([tuple(midpoints[depth_pair]), tuple(midpoints[depth_pair + 2])])
        records.append([parcel_id, "depth", depth_line.length, method, depth_line])
        records.append([parcel_id, "width", width_line.length, method, width_line])

    return gpd.GeoDataFrame(records, columns=columns, geometry="geometry", crs=buildings.crs)
