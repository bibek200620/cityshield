import type { Map } from "maplibre-gl";

const BUILDING_ID = "cityshield-drive-buildings";

export function showNavigationScene(map: Map) {
  const style = map.getStyle();
  if (!style) return false;
  const label = style.layers.find((layer) => layer.type === "symbol")?.id;

  const building = style.layers.find((layer) => "source-layer" in layer && layer["source-layer"] === "buildings" && layer.type === "fill");
  if (building && "source" in building && !map.getLayer(BUILDING_ID)) {
    map.addLayer({
      id: BUILDING_ID, type: "fill-extrusion", source: building.source, "source-layer": "buildings", minzoom: 14,
      paint: {
        "fill-extrusion-color": "#c9d9e6",
        "fill-extrusion-height": ["max", 4, ["to-number", ["get", "height"], 8]],
        "fill-extrusion-base": ["max", 0, ["to-number", ["get", "min_height"], 0]],
        "fill-extrusion-opacity": .86,
      },
    }, label);
  }

  map.getCanvas().setAttribute("aria-label", "3D navigation map");
  return true;
}

export function clearNavigationScene(map: Map) {
  if (map.getStyle() && map.getLayer(BUILDING_ID)) map.removeLayer(BUILDING_ID);
  const canvas = map.getCanvas();
  if (canvas.getAttribute("aria-label") === "3D navigation map") canvas.setAttribute("aria-label", "Map");
}
