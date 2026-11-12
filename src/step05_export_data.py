from pathlib import Path

import geopandas as gpd
import pandas as pd


def export_data(
    layers: dict[str, gpd.GeoDataFrame],
    output_dir: Path,
) -> dict[str, Path]:
    """Write each layer as a GeoJSON file named after its key."""
    output_dir = Path(output_dir).expanduser()
    output_dir.mkdir(parents=True, exist_ok=True)

    output_paths = {}
    for name, dataset in layers.items():
        output_path = output_dir / f"{name}.geojson"
        dataset.to_file(output_path, driver="GeoJSON", index=False)
        output_paths[name] = output_path
    return output_paths