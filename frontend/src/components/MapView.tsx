import { useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import type { CXCameraAction } from "./mascot/cxCommands";
import type { Layer } from "@deck.gl/core";
import { PathLayer, PolygonLayer, ScatterplotLayer } from "@deck.gl/layers";
import { MapboxOverlay } from "@deck.gl/mapbox";
import maplibregl from "maplibre-gl";
import { api, type CityFloodCell, type CityFloodResponse, type DrivingOption, type LatLng, type NodePrediction, type RoadRunoffForecast, type RoadSegment, type ScenarioRouteExposure, type TrafficLevel } from "../api/client";
import { createIndiaHexGrid, getMapDetail, summarizeHexes, type HexCell, type HexGrids, type HexSummary, type IndiaBoundary, type IndiaGridCell, type MapBounds, type MapDetail } from "../map/hexGrid";
import { loadIndiaHexWeather, type IndiaHexWeather } from "../map/nationalHexWeather";
import { createRoadRunoffScreen, ROAD_RUNOFF_BANDS, ROAD_SCREEN_MIN_ZOOM, roadRunoffBand, type RoadRunoff } from "../map/roadRunoff";
import { useFloodStore } from "../store/useFloodStore";
import type { MapPlace } from "./PlaceSearch";
import { pathForFraction, routeVertexDistances, type LiveLocation, type NavigationMode, type RouteMatch, type Waypoints } from "../map/drivingPlanner";
import Icon from "./Icon";
import { clearNavigationScene, showNavigationScene } from "../map/navigationScene";

export interface CityHeat {
  scene_id: string;
  date: string;
  resolution_m: number;
  valid_pixel_fraction: number;
  rmse_c: number;
  cells: [lng: number, lat: number, temperature: number, gridKey?: string][];
}

const BASEMAP_STYLE = "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json";
const AREA_VIEW = { padding: 48, maxZoom: 14.2 };
const INDIA_BOUNDS: maplibregl.LngLatBoundsLike = [[68, 6], [98, 38]];
const INDIA_VIEW = { padding: 30, duration: 0 };
const roadForecastTime = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" });
const roadForecastRefreshMs = 5 * 60_000;
const SURFACE_TEMPERATURE_TILES = "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/MODIS_Terra_L3_Land_Surface_Temp_Daily_Day/default/default/GoogleMapsCompatible_Level7/{z}/{y}/{x}.png";
const ROAD_COLORS = {
  clear: [80, 124, 179],
  at_risk: [177, 103, 32],
  flooded: [175, 45, 48],
} satisfies Record<RoadSegment["state"], [number, number, number]>;
const RUNOFF_COLORS: [number, number, number][] = [[119, 66, 179], [145, 28, 145], [97, 18, 85]];
const RAINFALL_PROXY_COLORS: [number, number, number][] = [
  [29, 119, 143], [52, 146, 139], [109, 174, 151], [165, 194, 151],
  [214, 217, 153], [218, 180, 107], [193, 128, 75], [143, 88, 61],
];
const TRAFFIC_COLORS = {
  clear: [34, 106, 217],
  slow: [239, 178, 20],
  heavy: [208, 42, 42],
  unknown: [97, 111, 135],
} satisfies Record<TrafficLevel, [number, number, number]>;
const GUIDANCE_COLOR: [number, number, number] = [36, 95, 177];
const TRAFFIC_LABELS: Record<TrafficLevel, string> = {
  clear: "No delay reported", slow: "Slow traffic", heavy: "Heavy delay or closure", unknown: "No segment detail",
};
const TEMPERATURE_PALETTE = [
  [234, 244, 255], [193, 218, 243], [147, 177, 215], [99, 127, 170],
  [55, 78, 122], [32, 91, 119], [28, 119, 130], [70, 144, 136],
  [141, 166, 137], [193, 180, 139], [204, 158, 112], [196, 124, 77],
  [183, 83, 74], [163, 46, 68], [119, 19, 50], [83, 7, 31],
] as const;

const FLOOD_LEGEND = [
  { label: "0 mm", color: RAINFALL_PROXY_COLORS[0] },
  { label: ">0–5 mm", color: RAINFALL_PROXY_COLORS[2] },
  { label: ">5–20 mm", color: RAINFALL_PROXY_COLORS[5] },
  { label: ">20 mm", color: RAINFALL_PROXY_COLORS[7] },
  { label: "Permanent water", color: [129, 141, 148] },
] as const;

function floodScreenColor(score: number | null): [number, number, number, number] {
  const index = score === null ? 4 : score === 0 ? 0 : score <= 5 ? 1 : score <= 20 ? 2 : 3;
  return [...FLOOD_LEGEND[index].color, index === 0 ? 110 : 175];
}

function depthColor(depth: number): [number, number, number, number] {
  const color = depth > 0.30 ? ROAD_COLORS.flooded : depth >= 0.15 ? ROAD_COLORS.at_risk : ROAD_COLORS.clear;
  return [...color, 235];
}

function temperatureColor(temperature: number): [number, number, number, number] {
  const position = Math.max(0, Math.min(1, (temperature - 15) / 30)) * (TEMPERATURE_PALETTE.length - 1);
  const lower = Math.floor(position);
  const upper = Math.min(TEMPERATURE_PALETTE.length - 1, lower + 1);
  const fraction = position - lower;
  return [0, 1, 2].map((channel) => Math.round(
    TEMPERATURE_PALETTE[lower][channel] + (TEMPERATURE_PALETTE[upper][channel] - TEMPERATURE_PALETTE[lower][channel]) * fraction,
  )).concat(178) as [number, number, number, number];
}

function temperatureLegendStyle() {
  const stops = TEMPERATURE_PALETTE.map((color, index) => {
    const percent = (index / (TEMPERATURE_PALETTE.length - 1) * 100).toFixed(2);
    return `rgba(${color.join(",")},0.698) ${percent}%`;
  });
  return { backgroundImage: `linear-gradient(90deg, ${stops.join(",")})` };
}

function rainfallProxyColor(rainfallMm: number): [number, number, number, number] {
  const index = rainfallMm < 1 ? 0 : rainfallMm <= 5 ? 2 : rainfallMm <= 20 ? 5 : 7;
  return [...RAINFALL_PROXY_COLORS[index], rainfallMm < 1 ? 100 : 185];
}

function rainfallSwatchStyle(color: [number, number, number], opacity: number) {
  return { backgroundColor: `rgba(${color.join(",")},${opacity / 255})` };
}

function valueOrUnavailable(value: number | null | undefined, suffix = "") {
  return value === null || value === undefined ? "Unavailable" : `${value.toFixed(1)}${suffix}`;
}

function floodRainStatus(rainfallMm: number | null | undefined) {
  if (rainfallMm === null || rainfallMm === undefined) return "Unavailable";
  if (rainfallMm < 1) return "Dry (rainfall screen)";
  if (rainfallMm <= 5) return "Wet (rainfall screen)";
  if (rainfallMm <= 20) return "Warning (rainfall screen)";
  return "Danger (rainfall screen)";
}

function heatTooltip(cell: IndiaWeatherHex, heatOffset: number) {
  const validAt = cell.validStart ? ` (forecast for ${new Date(cell.validStart).toLocaleString()})` : " (forecast)";
  return [
    `Current temperature: ${valueOrUnavailable(cell.airTemperatureC === null ? null : cell.airTemperatureC + heatOffset, " °C")}${validAt}`,
    `Feels like temperature: ${valueOrUnavailable(cell.feelsLikeC, " °C")}`,
    "Alert level: Unavailable (official area warning not connected)",
    `Wind speed: ${valueOrUnavailable(cell.windSpeedKmh, " km/h")}`,
    "UV index: Unavailable",
    "Air quality: Unavailable",
    "Surface temperature: Unavailable (no numeric satellite reading for this hex)",
  ].join("\n");
}

function floodTooltip(cell: Pick<IndiaWeatherHex, "airTemperatureC" | "relativeHumidityPct" | "rainfall24hMm">,
  localRunoff?: number | null, validStart?: string) {
  const status = localRunoff === undefined
    ? floodRainStatus(cell.rainfall24hMm)
    : localRunoff === null ? "No local runoff estimate"
      : `Terrain runoff screen ${localRunoff.toFixed(1)} mm (not observed flooding)`;
  const validAt = validStart ? ` (forecast for ${new Date(validStart).toLocaleString()})` : " (forecast)";
  return [
    `Status: ${status}`,
    "Water level: Unavailable (no colocated gauge data)",
    "Rate of rise: Unavailable (no gauge time series)",
    `Temperature (current): ${valueOrUnavailable(cell.airTemperatureC, " °C")}${validAt}`,
    `Humidity: ${valueOrUnavailable(cell.relativeHumidityPct, "%")}`,
    `Rainfall: ${valueOrUnavailable(cell.rainfall24hMm, " mm / 24 h forecast")}`,
  ].join("\n");
}

type IndiaWeatherHex = IndiaGridCell & Omit<IndiaHexWeather, "id">;
type CityFloodHover = HexSummary & { weather: IndiaWeatherHex | null };

type RoadHotspot = RoadRunoff & { point: [number, number] };

function openStreetView([lng, lat]: RoadHotspot["point"]) {
  const params = new URLSearchParams({ api: "1", map_action: "pano", viewpoint: `${lat.toFixed(6)},${lng.toFixed(6)}` });
  window.open(`https://www.google.com/maps/@?${params}`, "_blank", "noopener,noreferrer");
}

export default function MapView({
  place, cityFlood, scenarioRoadError, onReset, onCurrentLocation, drivePoints, drivingRoutes, selectedDrivingId, onPickPoint,
  navigation, assistant, weatherWidget, scenarioRoute, trafficSegments, cameraControl,
}: {
  place: MapPlace | null;
  cityFlood: Extract<CityFloodResponse, { status: "ready" }> | null;
  scenarioRoadError: string | null;
  onReset: () => void;
  onCurrentLocation?: (location: LatLng) => void;
  drivePoints: Waypoints;
  drivingRoutes?: DrivingOption[];
  selectedDrivingId: string;
  onPickPoint?: (point: LatLng) => void;
  navigation: { mode: NavigationMode; location: LiveLocation | null; routeMatch: RouteMatch | null };
  assistant: ReactNode;
  weatherWidget: ReactNode;
  scenarioRoute?: ScenarioRouteExposure;
  trafficSegments?: DrivingOption["traffic_segments"];
  cameraControl: MutableRefObject<((action: CXCameraAction) => void) | null>;
}) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const overlay = useRef<MapboxOverlay | null>(null);
  const currentLocationHandler = useRef(onCurrentLocation);
  currentLocationHandler.current = onCurrentLocation;
  const driveMarker = useRef<maplibregl.Marker | null>(null);
  const [mapError, setMapError] = useState(false);
  const [detail, setDetail] = useState<MapDetail>("city");
  const [hexGrids, setHexGrids] = useState<HexGrids | null>(null);
  const [fineHexes, setFineHexes] = useState<HexCell[] | null>(null);
  const fineHexesRequest = useRef<AbortController | null>(null);
  const [indiaBoundary, setIndiaBoundary] = useState<IndiaBoundary | null>(null);
  const [viewBounds, setViewBounds] = useState<MapBounds | null>(null);
  const [viewZoom, setViewZoom] = useState(5);
  const [nationalWeather, setNationalWeather] = useState<IndiaHexWeather[]>([]);
  const [nationalWeatherLoading, setNationalWeatherLoading] = useState(false);
  const [nationalWeatherError, setNationalWeatherError] = useState<string | null>(null);
  const [roadForecast, setRoadForecast] = useState<RoadRunoffForecast | null>(null);
  const [roadScreen, setRoadScreen] = useState<{
    source: Extract<RoadRunoffForecast, { status: "ready" }>["cells"];
    segments: RoadRunoff[];
    status: "ready" | "unavailable";
  } | null>(null);
  const [pickedRoad, setPickedRoad] = useState<RoadRunoff | null>(null);
  const result = useFloodStore((s) => s.simulateResult);
  const route = useFloodStore((s) => s.route);
  const selectedRoute = useFloodStore((s) => s.selectedRouteId);
  const selectNode = useFloodStore((s) => s.selectNode);
  const visibility = useFloodStore((s) => s.layerVisibility);
  const simulationActive = useFloodStore((s) => s.simulationActive);
  const currentSurfaceTemperature = useRef(visibility.surfaceTemperature);
  currentSurfaceTemperature.current = visibility.surfaceTemperature;
  const heatOffset = useFloodStore((s) => s.heatOffsetC);
  const currentHeatOffset = useRef(heatOffset);
  currentHeatOffset.current = heatOffset;
  const nationalLayerActive = visibility.floodDepth || visibility.heat || visibility.combined;
  const centerLng = viewBounds ? (viewBounds[0][0] + viewBounds[1][0]) / 2 : null;
  const centerLat = viewBounds ? (viewBounds[0][1] + viewBounds[1][1]) / 2 : null;
  const inBengaluruView = viewZoom >= 10.5 && centerLng !== null && centerLat !== null
    && centerLng >= 77.39 && centerLng <= 77.85 && centerLat >= 12.57 && centerLat <= 13.21;
  const roadCoverageVisible = Boolean(viewBounds && viewBounds[0][0] <= 77.85 && viewBounds[1][0] >= 77.39
    && viewBounds[0][1] <= 13.21 && viewBounds[1][1] >= 12.57);
  const canScreenRoads = visibility.cityRoads && roadCoverageVisible && viewZoom >= ROAD_SCREEN_MIN_ZOOM;
  const forecastActive = canScreenRoads && !simulationActive;
  const readyRoadForecast = roadForecast?.status === "ready" ? roadForecast : null;
  const roadCells = simulationActive ? cityFlood?.cells : readyRoadForecast?.cells;
  const localFloodReady = visibility.floodDepth && Boolean(cityFlood);
  const bellandurDetailActive = Boolean(inBengaluruView && localFloodReady);
  const indiaGrid = useMemo(() => viewBounds && indiaBoundary && nationalLayerActive
    ? createIndiaHexGrid(viewBounds, viewZoom, indiaBoundary)
    : [], [indiaBoundary, nationalLayerActive, viewBounds, viewZoom]);
  const indiaWeatherHexes = useMemo(() => {
    const weatherById = new Map(nationalWeather.map((cell) => [cell.id, cell]));
    return indiaGrid.flatMap((cell) => {
      const weather = weatherById.get(cell.id);
      return weather ? [{ ...cell, ...weather }] : [];
    });
  }, [indiaGrid, nationalWeather]);
  const indiaRainHexes = useMemo(() => visibility.floodDepth
    ? indiaWeatherHexes.filter((cell) => cell.rainfall24hMm !== null)
    : [], [indiaWeatherHexes, visibility.floodDepth]);
  const indiaHeatHexes = useMemo(() => visibility.heat
    ? indiaWeatherHexes.filter((cell) => cell.airTemperatureC !== null)
    : [], [indiaWeatherHexes, visibility.heat]);
  const indiaCompoundHexes = useMemo(() => visibility.combined
    ? indiaWeatherHexes.filter((cell) => cell.airTemperatureC !== null && cell.rainfall24hMm !== null)
    : [], [indiaWeatherHexes, visibility.combined]);
  // Use the finest bundled mesh for local flood screening at close zoom.
  const mesh = detail === "cells"
    ? fineHexes ?? hexGrids?.district
    : hexGrids?.[detail];
  const selectedDrivingRoute = drivingRoutes?.find((option) => option.id === selectedDrivingId) ?? null;
  const navigationActive = navigation.mode !== "idle" && navigation.mode !== "error";
  const simulatedDrive = navigation.mode === "simulating" || navigation.mode === "arrived";
  const currentRoadScreen = canScreenRoads && roadScreen?.source === roadCells ? roadScreen : null;
  const roadSegments = currentRoadScreen?.segments;
  const roadRiskPoints = useMemo(() => {
    const candidates: RoadHotspot[] = [];
    const unique = new Set<string>();
    for (const segment of roadSegments ?? []) {
      if (segment.runoffMm < 1) continue;
      const point: [number, number] = [
        (segment.path[0][0] + segment.path[1][0]) / 2,
        (segment.path[0][1] + segment.path[1][1]) / 2,
      ];
      const key = `${point[0].toFixed(6)}:${point[1].toFixed(6)}`;
      if (unique.has(key)) continue;
      unique.add(key);
      candidates.push({ ...segment, point });
    }
    const minimumDistanceM = viewZoom < 10.5 ? 350 : viewZoom < 12 ? 220
      : viewZoom < 13.5 ? 140 : viewZoom < 15 ? 90 : 55;
    const buckets = new Map<string, { x: number; y: number }[]>();
    const accepted: RoadHotspot[] = [];
    const minimumDistanceSquared = minimumDistanceM ** 2;
    candidates.sort((left, right) => right.runoffMm - left.runoffMm);
    for (const candidate of candidates) {
      const [lng, lat] = candidate.point;
      const x = lng * 111_320 * Math.cos(lat * Math.PI / 180);
      const y = lat * 110_574;
      const bucketX = Math.floor(x / minimumDistanceM);
      const bucketY = Math.floor(y / minimumDistanceM);
      let tooClose = false;
      for (let dx = -1; dx <= 1 && !tooClose; dx++) {
        for (let dy = -1; dy <= 1 && !tooClose; dy++) {
          for (const nearby of buckets.get(`${bucketX + dx}:${bucketY + dy}`) ?? []) {
            if ((nearby.x - x) ** 2 + (nearby.y - y) ** 2 < minimumDistanceSquared) {
              tooClose = true;
              break;
            }
          }
        }
      }
      if (tooClose) continue;
      accepted.push(candidate);
      const key = `${bucketX}:${bucketY}`;
      const bucket = buckets.get(key);
      if (bucket) bucket.push({ x, y });
      else buckets.set(key, [{ x, y }]);
    }
    return accepted;
  }, [roadSegments, viewZoom]);
  const selectedRoad = pickedRoad && roadSegments?.includes(pickedRoad) ? pickedRoad : null;

  useEffect(() => {
    if (!forecastActive) {
      setRoadForecast(null);
      return;
    }
    const controller = new AbortController();
    let nextRefresh: number;
    async function refresh() {
      try {
        const next = await api.getRoadRunoffForecast(controller.signal);
        if (!controller.signal.aborted) setRoadForecast(next);
      } catch {
        if (!controller.signal.aborted) setRoadForecast({ status: "unavailable", message: "Could not load the Bengaluru road forecast." });
      } finally {
        if (!controller.signal.aborted) nextRefresh = window.setTimeout(refresh, roadForecastRefreshMs);
      }
    }
    void refresh();
    return () => {
      controller.abort();
      window.clearTimeout(nextRefresh);
    };
  }, [forecastActive]);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/data/india-boundary.geojson", { signal: controller.signal })
      .then((response) => response.ok ? response.json() as Promise<IndiaBoundary> : null)
      .then((feature) => { if (feature) setIndiaBoundary(feature); })
      .catch(() => {});
    fetch("/data/bengaluru-hexes.json", { signal: controller.signal })
      .then((response) => response.ok ? response.json() as Promise<HexGrids> : null)
      .then(setHexGrids)
      .catch(() => {
        // The source overlays are still usable if the display grid is missing.
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!bellandurDetailActive || detail !== "cells" || fineHexes || fineHexesRequest.current) return;
    const controller = new AbortController();
    fineHexesRequest.current = controller;
    void fetch("/data/bengaluru-hexes-fine.json", { signal: controller.signal })
      .then((response) => response.ok ? response.json() as Promise<HexCell[]> : null)
      .then((cells) => { if (cells && !controller.signal.aborted) setFineHexes(cells); })
      .catch(() => {})
      .finally(() => { if (fineHexesRequest.current === controller) fineHexesRequest.current = null; });
  }, [bellandurDetailActive, detail, fineHexes]);

  useEffect(() => () => fineHexesRequest.current?.abort(), []);

  const floodHexes = useMemo<CityFloodHover[]>(() => {
    if (!mesh || !visibility.floodDepth || !cityFlood || !bellandurDetailActive) return [];
    const values = new Map<string, number | null>();
    for (const cell of cityFlood.cells) {
      values.set(cell.id.split(":").slice(0, 2).join(":"), cell.screen_mm);
    }
    const weatherById = new Map(indiaWeatherHexes.map((cell) => [cell.id, cell]));
    return summarizeHexes(mesh, values).map((summary) => {
      const ring = summary.rings[0] ?? [];
      const center = ring.length ? {
        lng: ring.reduce((total, point) => total + point[0], 0) / ring.length,
        lat: ring.reduce((total, point) => total + point[1], 0) / ring.length,
      } : null;
      let nearest: IndiaWeatherHex | null = null;
      let nearestDistance = Infinity;
      if (center) for (const candidate of indiaWeatherHexes) {
        const distance = (candidate.center.lng - center.lng) ** 2 * Math.cos(center.lat * Math.PI / 180) ** 2
          + (candidate.center.lat - center.lat) ** 2;
        if (distance < nearestDistance) {
          nearestDistance = distance;
          nearest = weatherById.get(candidate.id) ?? null;
        }
      }
      return { ...summary, weather: nearest };
    });
  }, [bellandurDetailActive, cityFlood, indiaWeatherHexes, mesh, visibility.floodDepth]);

  const hasMapOverlay = Boolean((visibility.floodDepth && (cityFlood || indiaRainHexes.length))
    || (visibility.heat && indiaHeatHexes.length) || (visibility.combined && indiaCompoundHexes.length)
    || visibility.surfaceTemperature);
  const hasHexes = floodHexes.length > 0 || indiaGrid.length > 0
    || indiaRainHexes.length > 0 || indiaHeatHexes.length > 0;

  useEffect(() => {
    if (!container.current) return;
    let instance: maplibregl.Map;
    try {
      instance = new maplibregl.Map({
        container: container.current,
        style: BASEMAP_STYLE,
        bounds: INDIA_BOUNDS,
        fitBoundsOptions: INDIA_VIEW,
        attributionControl: { compact: true },
      });
    } catch {
      setMapError(true);
      return;
    }
    map.current = instance;
    cameraControl.current = (action) => {
      const duration = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 300;
      if (action.kind === "reset-map") {
        instance.fitBounds(INDIA_BOUNDS, { ...INDIA_VIEW, duration });
      } else if (action.kind === "zoom") {
        instance.zoomTo(instance.getZoom() + action.steps, { duration });
      } else {
        const canvas = instance.getCanvas();
        const x = canvas.clientWidth / 2;
        const y = canvas.clientHeight / 2;
        const directions = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1],
          east: [1, 0], west: [-1, 0], north: [0, -1], south: [0, 1] };
        const [horizontal, vertical] = directions[action.direction];
        const screenRelative = ["left", "right", "up", "down"].includes(action.direction);
        const bearing = screenRelative ? 0 : instance.getBearing() * Math.PI / 180;
        const step = Math.min(x, y) / 2;
        const dx = (horizontal * Math.cos(bearing) + vertical * Math.sin(bearing)) * step;
        const dy = (-horizontal * Math.sin(bearing) + vertical * Math.cos(bearing)) * step;
        instance.easeTo({ center: instance.unproject([x + dx, y + dy]), duration });
      }
    };
    const updateView = () => {
      setViewBounds(instance.getBounds().toArray() as MapBounds);
      setViewZoom(instance.getZoom());
    };
    instance.on("moveend", updateView);
    instance.once("load", updateView);
    let currentDetail = getMapDetail(instance.getZoom());
    setDetail(currentDetail);
    instance.on("zoom", () => {
      const next = getMapDetail(instance.getZoom());
      if (next === currentDetail) return;
      currentDetail = next;
      setDetail(next);
    });
    instance.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");
    instance.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-left");
    const geolocate = new maplibregl.GeolocateControl({
      positionOptions: { enableHighAccuracy: true, timeout: 10_000 },
      trackUserLocation: true,
      showUserLocation: true,
      showAccuracyCircle: true,
    });
    geolocate.on("geolocate", (event) => currentLocationHandler.current?.({ lat: event.coords.latitude, lng: event.coords.longitude }));
    instance.addControl(geolocate, "bottom-right");
    const deckOverlay = new MapboxOverlay({
      layers: [],
      getTooltip: ({ object, layer }) => {
        if (!object) return null;
        switch (layer?.id) {
          case "flood-nodes":
            return `Simulated depth: ${(object.depth_m_mean * 100).toFixed(1)} cm\nModel spread: ±${(object.depth_m_std * 100).toFixed(1)} cm`;
          case "flood-roads":
            return `Simulated road class: ${String(object.state).replace("_", " ")}`;
          case "forecast-road-runoff":
          case "scenario-road-runoff":
            return `${object.name}\n${roadRunoffBand(object.runoffMm).label} · ${object.runoffMm.toFixed(1)} mm of modeled runoff\n${layer.id === "forecast-road-runoff" ? "Forecast-based" : "Rainfall scenario"} · 300 m grid`;
          case "city-road-risk-points":
            return `${object.name}\n${object.runoffMm.toFixed(1)} mm screened runoff\nOpen 360° Street View (new tab)`;
          case "driving-traffic":
            return TRAFFIC_LABELS[object.level as TrafficLevel];
          case "driving-scenario":
            return object.high ? "Scenario runoff above 20 mm in this cell band" : "Road crossing a screened runoff area in the rainfall scenario";
          case "india-heat-hexes":
            return heatTooltip(object as IndiaWeatherHex, currentHeatOffset.current);
          case "india-rain-hexes":
            return floodTooltip(object as IndiaWeatherHex, undefined, object.validStart);
          case "india-compound-hexes": {
            const cell = object as IndiaWeatherHex;
            return [
              "Flood",
              floodTooltip(cell, undefined, cell.validStart),
              "Heat",
              heatTooltip(cell, currentHeatOffset.current),
            ].join("\n");
          }
          case "city-flood":
            return floodTooltip({ airTemperatureC: null, relativeHumidityPct: null, rainfall24hMm: null },
              object.screen_mm);
          case "city-flood-hexes":
            return floodTooltip(object.weather ?? {
              airTemperatureC: null, relativeHumidityPct: null, rainfall24hMm: null,
            }, object.value, object.weather?.validStart);
          default:
            return null;
        }
      },
    });
    instance.addControl(deckOverlay, "top-left");
    overlay.current = deckOverlay;
    instance.once("error", () => {
      if (!instance.isStyleLoaded()) setMapError(true);
    });
    instance.once("load", () => {
      setMapError(false);
      if (!instance.getSource("surface-temperature-imagery")) {
        instance.addSource("surface-temperature-imagery", {
          type: "raster", tiles: [SURFACE_TEMPERATURE_TILES], tileSize: 256, maxzoom: 7,
          bounds: [68, 6, 98, 38],
          attribution: "Daily daytime land-surface temperature imagery: NASA EOSDIS GIBS / MODIS Terra",
        });
        const firstLabel = instance.getStyle().layers?.find((layer) => layer.type === "symbol")?.id;
        instance.addLayer({
          id: "surface-temperature-imagery",
          type: "raster",
          source: "surface-temperature-imagery",
          layout: { visibility: currentSurfaceTemperature.current ? "visible" : "none" },
          paint: { "raster-opacity": 0.78 },
        }, firstLabel);
      }
      if (!instance.getSource("india-state-boundaries")) {
        instance.addSource("india-state-boundaries", {
          type: "geojson",
          data: "/data/india-state-boundaries.geojson",
          attribution: "State outlines: geoBoundaries / DataMeet · CC BY 2.5 IN",
        });
        const firstLabel = instance.getStyle().layers?.find((layer) => layer.type === "symbol")?.id;
        instance.addLayer({
          id: "india-state-boundaries",
          type: "line",
          source: "india-state-boundaries",
          paint: { "line-color": "#536b7d", "line-opacity": 0.58, "line-width": 1.1 },
        }, firstLabel);
      }
    });

    return () => {
      driveMarker.current?.remove();
      driveMarker.current = null;
      instance.off("moveend", updateView);
      instance.remove();
      overlay.current = null;
      map.current = null;
      cameraControl.current = null;
    };
  }, [cameraControl]);

  useEffect(() => {
    const instance = map.current;
    if (!instance) return;
    const updateVisibility = () => {
      if (instance.getLayer("surface-temperature-imagery")) {
        instance.setLayoutProperty("surface-temperature-imagery", "visibility",
          visibility.surfaceTemperature ? "visible" : "none");
      }
    };
    if (instance.isStyleLoaded()) updateVisibility();
    else instance.once("load", updateVisibility);
    return () => { instance.off("load", updateVisibility); };
  }, [visibility.surfaceTemperature]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || viewZoom < 5.8 || !instance.isStyleLoaded() || instance.getSource("india-district-boundaries")) return;
    instance.addSource("india-district-boundaries", {
      type: "geojson",
      data: "/data/india-district-boundaries.geojson",
      attribution: "District outlines: geoBoundaries · ODbL 1.0",
    });
    const firstLabel = instance.getStyle().layers?.find((layer) => layer.type === "symbol")?.id;
    instance.addLayer({
      id: "india-district-boundaries",
      type: "line",
      source: "india-district-boundaries",
      minzoom: 5.8,
      paint: { "line-color": "#738493", "line-opacity": 0.36, "line-width": 0.65 },
    }, firstLabel);
  }, [viewZoom]);

  useEffect(() => {
    if (!nationalLayerActive || !indiaGrid.length) {
      setNationalWeather([]);
      setNationalWeatherLoading(false);
      setNationalWeatherError(null);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setNationalWeatherLoading(true);
      setNationalWeatherError(null);
      void loadIndiaHexWeather(indiaGrid, controller.signal, (data, unavailable) => {
        if (!controller.signal.aborted) {
          setNationalWeather(data);
          setNationalWeatherError(unavailable
            ? data.length
              ? `${unavailable.toLocaleString("en-IN")} India forecast cells are unavailable; showing available values.`
              : `The India-wide forecast is unavailable for all ${unavailable.toLocaleString("en-IN")} visible cells. Try again shortly.`
            : null);
        }
      })
        .then((data) => { if (!controller.signal.aborted) setNationalWeather(data); })
        .catch((reason: unknown) => {
          if (!controller.signal.aborted) {
            setNationalWeatherError(reason instanceof Error
              ? reason.message : "India-wide forecast cells could not load. Try again shortly.");
          }
        })
        .finally(() => { if (!controller.signal.aborted) setNationalWeatherLoading(false); });
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [indiaGrid, nationalLayerActive]);

  useEffect(() => {
    const instance = map.current;
    if (!instance) return;
    if (!navigationActive) {
      clearNavigationScene(instance);
      return;
    }
    const update = () => {
      if (showNavigationScene(instance)) instance.off("style.load", update);
    };
    instance.on("style.load", update);
    update();
    return () => { instance.off("style.load", update); };
  }, [navigationActive]);

  useEffect(() => {
    const instance = map.current;
    if (!instance) return;
    const location = navigation.location;
    if (!navigationActive || !location) {
      driveMarker.current?.remove();
      driveMarker.current = null;
      instance.getContainer().querySelectorAll(".gps-navigation-marker").forEach((marker) => marker.remove());
      if (!navigationActive && (instance.getPitch() || instance.getBearing())) instance.jumpTo({ pitch: 0, bearing: 0 });
      if (!navigationActive && navigation.mode === "idle") {
        const bounds = new maplibregl.LngLatBounds();
        for (const coordinate of selectedDrivingRoute?.coordinates ?? []) bounds.extend(coordinate);
        if (!bounds.isEmpty()) {
          instance.fitBounds(bounds, {
            padding: 50,
            maxZoom: 15,
            duration: 500,
          });
        } else {
          instance.easeTo({ pitch: 0, bearing: 0, duration: 400 });
        }
      }
      return;
    }
    if (!driveMarker.current) {
      const element = document.createElement("div");
      element.className = "gps-navigation-marker";
      element.setAttribute("role", "img");
      element.setAttribute("aria-label", "Your current GPS location");
      element.innerHTML = '<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M16 2 27 27l-11-6-11 6L16 2Z"/></svg>';
      driveMarker.current = new maplibregl.Marker({
        element,
        anchor: "center",
        rotationAlignment: "map",
        pitchAlignment: "map",
      }).setLngLat([location.lng, location.lat]).addTo(instance);
    }
    driveMarker.current.getElement().setAttribute("aria-label", simulatedDrive ? "Simulated car location" : "Your current GPS location");
    const bearing = location.heading_deg ?? navigation.routeMatch?.bearing ?? 0;
    driveMarker.current.setLngLat([location.lng, location.lat]);
    if (navigation.mode === "arrived") return;
    driveMarker.current.setRotation(bearing);
    instance.easeTo({
      center: [location.lng, location.lat],
      zoom: 16.5,
      pitch: 55,
      bearing,
      duration: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 200,
    });
  }, [navigationActive, navigation.location, navigation.mode, navigation.routeMatch?.bearing, selectedDrivingRoute, simulatedDrive]);

  useEffect(() => {
    const instance = map.current;
    if (!instance) return;
    if (place) {
      const [west, south, east, north] = place.bounds;
      instance.fitBounds([[west, south], [east, north]], { ...AREA_VIEW, duration: 0 });
      const dot = document.createElement("div");
      dot.className = "place-marker";
      dot.setAttribute("aria-hidden", "true");
      const marker = new maplibregl.Marker({ element: dot }).setLngLat(place.center).addTo(instance);
      return () => {
        marker.remove();
      };
    } else {
      instance.fitBounds(INDIA_BOUNDS, INDIA_VIEW);
    }
  }, [place]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || !onPickPoint) return;
    const canvas = instance.getCanvas();
    const onClick = (event: maplibregl.MapMouseEvent) => {
      onPickPoint({ lat: event.lngLat.lat, lng: event.lngLat.lng });
    };
    canvas.style.cursor = "crosshair";
    instance.on("click", onClick);
    return () => {
      instance.off("click", onClick);
      canvas.style.cursor = "";
    };
  }, [onPickPoint]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || onPickPoint || !roadRiskPoints.length) return;
    const canvas = instance.getCanvas();
    const openNearest = (event: KeyboardEvent) => {
      if (event.key !== "Enter") return;
      const center = instance.project(instance.getCenter());
      let nearest: RoadHotspot | undefined;
      let best = Infinity;
      for (const hotspot of roadRiskPoints) {
        const position = instance.project(hotspot.point);
        const distance = Math.hypot(position.x - center.x, position.y - center.y);
        if (distance < best) { nearest = hotspot; best = distance; }
      }
      if (!nearest) return;
      event.preventDefault();
      openStreetView(nearest.point);
    };
    canvas.setAttribute("aria-description", "Press Enter to open Street View for the road hotspot nearest the map center in a new tab.");
    canvas.addEventListener("keydown", openNearest);
    return () => {
      canvas.removeEventListener("keydown", openNearest);
      canvas.removeAttribute("aria-description");
      if (canvas.style.cursor === "pointer") canvas.style.cursor = "";
    };
  }, [onPickPoint, roadRiskPoints]);

  useEffect(() => {
    const instance = map.current;
    if (!instance) return;
    const markers: maplibregl.Marker[] = [];
    for (const [index, point] of [drivePoints.source, drivePoints.destination].entries()) {
      if (!point || (index === 0 && navigationActive)) continue;
      const marker = document.createElement("div");
      marker.className = `route-marker marker-${index}`;
      marker.textContent = index === 0 ? "A" : "B";
      marker.setAttribute("aria-label", `${index === 0 ? "Source" : "Destination"}: ${point.name}`);
      markers.push(new maplibregl.Marker({ element: marker }).setLngLat([point.lng, point.lat]).addTo(instance));
    }
    return () => markers.forEach((marker) => marker.remove());
  }, [drivePoints, navigationActive]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || !drivingRoutes?.length || navigationActive) return;
    const bounds = new maplibregl.LngLatBounds();
    for (const option of drivingRoutes) {
      for (const coordinate of option.coordinates) bounds.extend(coordinate);
    }
    if (!bounds.isEmpty()) {
      instance.fitBounds(bounds, {
        padding: 50,
        maxZoom: 15,
        duration: 0,
      });
    }
  }, [drivingRoutes, navigationActive]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || !canScreenRoads || !roadCells?.length) return;
    const cells = roadCells;
    const screen = createRoadRunoffScreen(cells);
    let lastView = "";
    function updateScreen() {
      if (!instance || !instance.isStyleLoaded() || !instance.areTilesLoaded() || instance.isMoving()) return;
      const view = [instance.getBounds().toArray(), instance.getZoom(), instance.getPitch(), instance.getBearing()].join("|");
      if (view === lastView) return;
      lastView = view;
      const roadLayers = (instance.getStyle().layers ?? []).filter((layer) =>
        layer.type === "line" && "source-layer" in layer && (
          (layer["source-layer"] === "roads" && /^road_.*_case/.test(layer.id)) ||
          layer["source-layer"] === "transportation"
        )).map((layer) => layer.id);
      const roads = roadLayers.length ? instance.queryRenderedFeatures({ layers: roadLayers }) : [];
      setRoadScreen({ source: cells, segments: screen(roads), status: roads.length ? "ready" : "unavailable" });
    }
    updateScreen();
    instance.on("idle", updateScreen);
    return () => { instance.off("idle", updateScreen); };
  }, [canScreenRoads, roadCells]);

  useEffect(() => {
    const layers: Layer[] = [];
    if (indiaHeatHexes.length) {
      layers.push(new PolygonLayer<IndiaWeatherHex>({
        id: "india-heat-hexes",
        data: indiaHeatHexes,
        getPolygon: (cell) => cell.rings,
        getFillColor: (cell) => temperatureColor((cell.airTemperatureC ?? 0) + heatOffset),
        getLineColor: [255, 255, 255, 190],
        lineWidthMinPixels: 1,
        pickable: true,
        updateTriggers: { getFillColor: heatOffset },
      }));
    }
    const loadedIndiaIds = new Set(nationalWeather.map((cell) => cell.id));
    const unfilledIndiaCells = indiaGrid.filter((cell) => !loadedIndiaIds.has(cell.id));
    if (unfilledIndiaCells.length && nationalLayerActive && nationalWeatherLoading) {
      layers.push(new PolygonLayer<IndiaGridCell>({
        id: "india-hex-grid-loading",
        data: unfilledIndiaCells,
        getPolygon: (cell) => cell.rings,
        stroked: true,
        getFillColor: [0, 0, 0, 0],
        getLineColor: [91, 119, 137, 90],
        lineWidthMinPixels: 0.7,
        pickable: false,
      }));
    }
    if (indiaRainHexes.length) {
      layers.push(new PolygonLayer<IndiaWeatherHex>({
        id: "india-rain-hexes",
        data: indiaRainHexes,
        getPolygon: (cell) => cell.rings,
        getFillColor: (cell) => rainfallProxyColor(cell.rainfall24hMm ?? 0),
        getLineColor: [46, 86, 117, 160],
        lineWidthMinPixels: 1,
        pickable: true,
      }));
    }
    if (indiaCompoundHexes.length) {
      layers.push(new PolygonLayer<IndiaWeatherHex>({
        id: "india-compound-hexes",
        data: indiaCompoundHexes,
        getPolygon: (cell) => cell.rings,
        getFillColor: (cell) => {
          const rain = cell.rainfall24hMm ?? 0;
          const temperature = (cell.airTemperatureC ?? -100) + heatOffset;
          return rain >= 20 && temperature >= 35 ? [112, 55, 142, 200] : [177, 187, 201, 70];
        },
        getLineColor: [255, 255, 255, 190],
        lineWidthMinPixels: 1,
        pickable: true,
        updateTriggers: { getFillColor: heatOffset },
      }));
    }
    if (floodHexes.length) {
      layers.push(new PolygonLayer<CityFloodHover>({
        id: "city-flood-hexes",
        data: floodHexes,
        getPolygon: (cell) => cell.rings,
        getFillColor: (cell) => floodScreenColor(cell.value),
        getLineColor: [46, 86, 117, 140],
        lineWidthMinPixels: 1,
        pickable: true,
      }));
    } else if (visibility.floodDepth && cityFlood) {
      layers.push(new PolygonLayer<CityFloodCell>({
        id: "city-flood",
        data: cityFlood.cells,
        getPolygon: (cell) => cell.rings,
        getFillColor: (cell) => floodScreenColor(cell.screen_mm),
        stroked: false,
        pickable: true,
      }));
    }
    if (roadSegments?.length) {
      layers.push(new PathLayer<RoadRunoff>({
        id: "road-runoff-outline",
        data: roadSegments,
        getPath: (segment) => segment.path,
        getColor: [255, 255, 255, 225],
        getWidth: (segment) => roadRunoffBand(segment.runoffMm).width + 2,
        widthUnits: "pixels",
      }), new PathLayer<RoadRunoff>({
        id: simulationActive ? "scenario-road-runoff" : "forecast-road-runoff",
        data: roadSegments,
        getPath: (segment) => segment.path,
        getColor: (segment) => roadRunoffBand(segment.runoffMm).color,
        getWidth: (segment) => roadRunoffBand(segment.runoffMm).width + (segment === selectedRoad ? 2 : 0),
        updateTriggers: { getWidth: selectedRoad },
        widthUnits: "pixels",
        pickable: true,
        onClick: ({ object }) => {
          if (!object || onPickPoint) return false;
          setPickedRoad(object);
          return true;
        },
      }));
    }
    if (roadRiskPoints.length) {
      layers.push(new ScatterplotLayer<RoadHotspot>({
        id: "city-road-risk-points",
        data: roadRiskPoints,
        getPosition: (hotspot) => hotspot.point,
        getRadius: 5,
        radiusMinPixels: 4,
        radiusMaxPixels: 7,
        getFillColor: [139, 39, 46, 235],
        getLineColor: [255, 255, 255, 245],
        lineWidthMinPixels: 1,
        stroked: true,
        pickable: !onPickPoint,
        onClick: ({ object }) => {
          if (!object || onPickPoint) return false;
          openStreetView(object.point);
          return true;
        },
        onHover: ({ object }) => {
          const canvas = map.current?.getCanvas();
          if (canvas && !onPickPoint) canvas.style.cursor = object ? "pointer" : "";
        },
      }));
    }
    if (visibility.pilotFlood && result) {
      layers.push(new PathLayer<RoadSegment>({
        id: "flood-roads",
        data: result.road_segments,
        getPath: (segment) => segment.geometry.coordinates,
        getColor: (segment) => ROAD_COLORS[segment.state],
        getWidth: (segment) => segment.state === "clear" ? 1.5 : 3.5,
        widthUnits: "pixels",
        pickable: true,
      }));
      layers.push(new ScatterplotLayer<NodePrediction>({
        id: "flood-nodes",
        data: result.node_predictions,
        getPosition: (node) => [node.lng, node.lat],
        getRadius: 3,
        radiusUnits: "pixels",
        getFillColor: (node) => depthColor(node.depth_m_mean),
        pickable: true,
        onClick: ({ object }) => {
          if (object) selectNode((object as NodePrediction).node_id);
          return Boolean(object);
        },
      }));
    }
    if (route && !drivingRoutes?.length) {
      const routes = [
        { id: "shortest", path: route.baseline_route_geometry?.coordinates, color: [92, 105, 120] as const },
        { id: "recommended", path: route.route_geometry?.coordinates, color: [36, 119, 168] as const },
      ];
      const alternate = route.routes?.find((option) => option.id === selectedRoute);
      if (alternate && !routes.some((option) => option.id === alternate.id)) {
        layers.push(new PathLayer({
          id: "route-alternate",
          data: [{ path: alternate.geometry.coordinates }],
          getPath: (item) => item.path,
          getColor: [129, 78, 180],
          getWidth: 5,
          widthUnits: "pixels",
        }));
      }
      for (const option of routes) {
        if (!option.path?.length) continue;
        layers.push(new PathLayer({
          id: `route-${option.id}`,
          data: [{ path: option.path }],
          getPath: (item) => item.path,
          getColor: [...option.color, selectedRoute === option.id ? 255 : 110],
          getWidth: selectedRoute === option.id ? 5 : 2,
          widthUnits: "pixels",
        }));
      }
    }
    if (drivingRoutes?.length) {
      const selected = drivingRoutes.find((option) => option.id === selectedDrivingId);
      const selectedColor = navigationActive ? GUIDANCE_COLOR : TRAFFIC_COLORS.unknown;
      const selectedWidth = navigationActive ? 8 : 7;
      const paths = drivingRoutes.filter((option) => option !== selected);
      if (selected) paths.push(selected);
      layers.push(new PathLayer<DrivingOption>({
        id: "driving-route-options",
        data: paths,
        getPath: (option) => option.coordinates,
        getColor: (option) => option.id === selectedDrivingId ? selectedColor : [87, 104, 140, 140],
        getWidth: (option) => option.id === selectedDrivingId ? selectedWidth : 4,
        widthUnits: "pixels",
        capRounded: true,
        jointRounded: true,
        updateTriggers: { getColor: [selectedDrivingId, navigationActive], getWidth: [selectedDrivingId, navigationActive] },
      }));
      if (selected && scenarioRoute?.spans.length) {
        const distances = routeVertexDistances(selected.coordinates);
        const paths = (spans: ScenarioRouteExposure["spans"], high: boolean) => spans.map(({ start, end }) => ({
          high, coordinates: pathForFraction(selected.coordinates, distances, start, end),
        }));
        layers.push(new PathLayer<{ high: boolean; coordinates: DrivingOption["coordinates"] }>({
          id: "driving-scenario",
          data: [...paths(scenarioRoute.spans, false), ...paths(scenarioRoute.high_spans, true)],
          getPath: (span) => span.coordinates,
          getColor: (span) => [...RUNOFF_COLORS[span.high ? 2 : 0], 220],
          getWidth: 15,
          widthUnits: "pixels",
          pickable: true,
          jointRounded: true,
        }));
        layers.push(new PathLayer<DrivingOption>({
          id: "scenario-route-centerline", data: [selected], getPath: (option) => option.coordinates,
          getColor: selectedColor, getWidth: selectedWidth, widthUnits: "pixels", jointRounded: true,
        }));
      }
      const traffic = trafficSegments ?? selected?.traffic_segments;
      if (selected && traffic?.length) {
        layers.push(new PathLayer<{ level: TrafficLevel; coordinates: DrivingOption["coordinates"] }>({
          id: "driving-traffic",
          data: traffic.map((span) => ({
            level: span.level,
            coordinates: selected.coordinates.slice(span.start_index, span.end_index + 1),
          })),
          getPath: (span) => span.coordinates,
          getColor: (span) => TRAFFIC_COLORS[span.level],
          getWidth: 7,
          widthUnits: "pixels",
          pickable: true,
          jointRounded: true,
        }));
      }
    }
    overlay.current?.setProps({ layers });
  }, [cityFlood, floodHexes, indiaGrid, indiaHeatHexes, indiaRainHexes, indiaCompoundHexes, nationalLayerActive, nationalWeather,
    nationalWeatherLoading,
    result, route, selectedRoute, visibility, drivingRoutes, selectedDrivingId, heatOffset, roadSegments,
    scenarioRoute, trafficSegments, selectNode, simulationActive, selectedRoad, onPickPoint, roadRiskPoints, navigationActive]);

  return (
    <>
      <div className="map-frame">
        <div ref={container} className="map-canvas" aria-label="Interactive India map" />
        {mapError && <p className="map-status" role="status">Basemap unavailable. Check your connection or browser graphics support.</p>}
        <button className="map-reset" type="button" aria-label="View all India" title="View all India"
          onClick={() => { onReset(); map.current?.fitBounds(INDIA_BOUNDS, INDIA_VIEW); }}>
          <Icon name="extent" /><span>View all India</span>
        </button>
      </div>
      <div className="map-footer">{assistant}</div>
      <aside className="map-info-rail" aria-label="Forecast and map information">
        <div className="map-weather">{weatherWidget}</div>
        <section className="map-legend" aria-labelledby="legend-title" data-road-runoff={visibility.cityRoads || undefined}>
          <div className="legend-heading">
            <h3 id="legend-title">Map legend</h3>
            {hasMapOverlay && <strong className="map-detail" role="status">
              {visibility.surfaceTemperature && !nationalLayerActive ? "Satellite surface-temperature imagery"
                : indiaGrid.length ? nationalWeatherLoading ? "India forecast hexes · loading values"
                : nationalWeatherError ? nationalWeather.length
                  ? "India forecast hexes · partial coverage" : "India hex grid · forecast unavailable"
                  : "India forecast hexes"
                : hasHexes ? detail === "city" ? "City hexagons · averages" : "District hexagons · averages"
                  : "Waiting for layer data"}
            </strong>}
          </div>
          <p className="coverage-note">India state outlines show at all zooms; district outlines appear as you zoom in. Districts are not exact city limits.</p>
          {nationalLayerActive && nationalWeatherLoading && <p className="coverage-note" role="status">Loading India-wide weather cells…</p>}
          {nationalWeatherError && <p className="coverage-note" role="alert">{nationalWeatherError}</p>}
          {visibility.floodDepth && indiaRainHexes.length > 0 && <div className="flood-legend">
            <strong>24-hour forecast accumulation</strong>
            {[
              { label: "<1 mm", color: RAINFALL_PROXY_COLORS[0] },
              { label: "1–5 mm", color: RAINFALL_PROXY_COLORS[2] },
              { label: ">5–20 mm", color: RAINFALL_PROXY_COLORS[5] },
              { label: ">20 mm", color: RAINFALL_PROXY_COLORS[7] },
            ].map(({ label, color }) => (
              <span key={label}><i style={rainfallSwatchStyle(color, color === RAINFALL_PROXY_COLORS[0] ? 100 : 185)} />{label}</span>
            ))}
          </div>}
          {visibility.floodDepth && cityFlood && <div className="flood-legend">
            <strong>Runoff on terrain depressions</strong>
            {FLOOD_LEGEND.map(({ label, color }) => (
              <span key={label}><i style={{ background: `rgb(${color.join(",")})` }} /> {label}</span>
            ))}
          </div>}
          {visibility.pilotFlood && <>
            <span><i className="road-segment-swatch" /> Simulated road segments · risk-colored</span>
            <span><i style={{ background: "#507cb3" }} /> Depth &lt;15 cm</span>
            <span><i style={{ background: "#b16720" }} /> 15–30 cm</span>
            <span><i style={{ background: "#af2d30" }} /> &gt;30 cm</span>
          </>}
          {visibility.cityRoads && <div className="flood-legend road-runoff-legend">
            <strong>{simulationActive ? "Road runoff · rainfall scenario" : "Road flood risk · next 3 hours"}</strong>
            {roadRiskPoints.length > 0 && <span><i className="road-risk-dot" /> Select a hotspot for 360° Street View</span>}
            {roadSegments?.length ? ROAD_RUNOFF_BANDS.map(({ label, range, color }) => <span key={label}>
              <i style={{ background: `rgb(${color.join(",")})` }} />{label} · {range}
            </span>) : <span role="status">{mapError ? "Road geometry unavailable."
              : !roadCoverageVisible ? "Move the map to Bengaluru."
                : !canScreenRoads ? "Zoom in to see Bengaluru road segments."
                  : simulationActive && scenarioRoadError ? scenarioRoadError
                    : !simulationActive && roadForecast?.status === "unavailable" ? roadForecast.message
                      : roadCells?.length === 0 ? "No Bengaluru cells reach 1 mm of modeled runoff in this forecast."
                        : currentRoadScreen?.status === "unavailable" ? "No road geometry at this zoom. Try zooming in."
                          : currentRoadScreen?.status === "ready" ? "No mapped roads cross flagged cells in this view."
                            : roadCells ? "Screening visible roads…" : simulationActive ? "Loading scenario runoff…" : "Loading Bengaluru road forecast…"}</span>}
            {!simulationActive && readyRoadForecast && <p className="coverage-note">
              Through {roadForecastTime.format(new Date(readyRoadForecast.forecast_through))} IST · {readyRoadForecast.forecast_points} forecast {readyRoadForecast.forecast_points === 1 ? "point" : "points"} · includes recent rain
            </p>}
            {selectedRoad && <p className="coverage-note" role="status">
              <strong>{selectedRoad.name}</strong> · {roadRunoffBand(selectedRoad.runoffMm).label} · {selectedRoad.runoffMm.toFixed(1)} mm
            </p>}
            <p className="coverage-note">Colors show modeled runoff in 300 m cells. Road depth and passability are unverified.</p>
          </div>}
          {selectedDrivingRoute && <div className="flood-legend">
            <strong>Selected route traffic</strong>
            {(["clear", "slow", "heavy", "unknown"] as const).map((level) => <span key={level}><i style={{ background: `rgb(${TRAFFIC_COLORS[level].join(",")})` }} />{TRAFFIC_LABELS[level]}</span>)}
            {scenarioRoute && <span><i style={{ background: `rgb(${RUNOFF_COLORS[0].join(",")})` }} />Scenario runoff along route</span>}
          </div>}
          {visibility.heat && indiaHeatHexes.length > 0 && <span><i className="heat-scale" style={temperatureLegendStyle()} /> 2 m air-temperature forecast</span>}
          {visibility.surfaceTemperature && <p className="coverage-note">Daily daytime satellite surface-temperature imagery · latest available scene · cloud gaps may appear. This is land-surface temperature, not air temperature or a forecast.</p>}
          {visibility.combined && <div className="flood-legend">
            <strong>Combined exposure screening</strong>
            <span><i style={{ background: "rgb(112,55,142)" }} />Rain ≥20 mm and air temperature ≥35 °C</span>
            <span><i style={{ background: "rgb(177,187,201)" }} />Below one or both screening thresholds</span>
            <p className="coverage-note">Illustrative overlap screen only; thresholds are not locally calibrated and do not represent a probability or official alert.</p>
          </div>}
          {nationalLayerActive && <p className="coverage-note">India-wide numerical forecast data at 0.25° resolution: heat shows 2 m air temperature at every zoom, never satellite land-surface temperature. Display hex sizes adapt to map zoom; closer zoom does not add forecast resolution. Accumulated precipitation is a screening proxy, not inundation depth. Validity window and model run are available on each hex. Boundary and basemap: © OpenStreetMap contributors.</p>}
          {!nationalLayerActive && !visibility.surfaceTemperature && <p className="coverage-note">Turn on Flood or Heat to show India-wide forecast hexes. Local flood screening is available for the Bengaluru study area.</p>}
        </section>
      </aside>
    </>
  );
}
