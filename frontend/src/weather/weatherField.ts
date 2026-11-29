import { MercatorCoordinate, type LngLatBounds } from "maplibre-gl";
import type { LatLng } from "../api/client";
import type { IconName } from "../components/Icon";
import { HOUR, type Field, type FieldSeries } from "./weatherData";

export type WeatherLayer = "precipitation" | "temperature" | "air" | "wind";
type Color = [number, number, number];
type Stop = [number, Color];

export const LAYERS = {
  precipitation: {
    name: "Precipitation", icon: "rain", unit: "mm/h", legend: ["0.1", "1", "5", "15", "30+"],
    description: "Precipitation for the hour starting at the selected time. Shading begins at 0.1 mm/h.",
    stops: [[0.1, [85, 161, 255]], [1, [62, 213, 219]], [5, [90, 231, 148]], [15, [251, 208, 87]], [30, [238, 124, 230]]],
  },
  temperature: {
    name: "Temperature", icon: "thermometer", unit: "°C", legend: ["≤−20", "0", "10", "20", "30", "45+"],
    description: "Forecast air temperature 2 m above ground.",
    stops: [[-20, [103, 87, 192]], [0, [56, 111, 217]], [10, [44, 169, 210]], [20, [95, 200, 146]], [30, [244, 158, 65]], [45, [211, 63, 73]]],
  },
  air: {
    name: "Air Quality", icon: "air", unit: "US AQI", legend: ["0–50", "51–100", "101–150", "151–200", "201–300", "301+"],
    description: "Modeled U.S. Air Quality Index, interpolated between samples.",
    stops: [[0, [85, 219, 143]], [51, [241, 220, 92]], [101, [251, 156, 75]], [151, [247, 93, 112]], [201, [184, 108, 225]], [301, [181, 73, 112]]],
  },
  wind: {
    name: "Wind", icon: "wind", unit: "km/h", legend: ["0", "15", "30", "50", "75+"],
    description: "Wind speed and direction 10 m above ground. Streaks follow the direction of travel.",
    stops: [[0, [40, 100, 169]], [15, [44, 164, 209]], [30, [75, 207, 192]], [50, [193, 224, 105]], [75, [245, 154, 76]]],
  },
} satisfies Record<WeatherLayer, { name: string; icon: IconName; unit: string; legend: string[]; description: string; stops: Stop[] }>;

export function airCategory(index: number) {
  if (index <= 50) return "Good";
  if (index <= 100) return "Moderate";
  if (index <= 150) return "Unhealthy for sensitive groups";
  if (index <= 200) return "Unhealthy";
  if (index <= 300) return "Very unhealthy";
  return "Hazardous";
}

const COLUMNS = 13;
const ROWS = 9;
const MAX_LATITUDE = 85.05112878;
const WORLD_EPSILON = 0.00000001;

export interface WeatherGrid {
  key: string;
  x: number;
  y: number;
  dx: number;
  dy: number;
  aspect: number;
  coordinates: [[number, number], [number, number], [number, number], [number, number]];
  locations: LatLng[];
}

function clampedLat(lat: number) {
  return Math.max(-MAX_LATITUDE, Math.min(MAX_LATITUDE, lat));
}

function decimalStep(span: number, slots: number) {
  // Half-octave steps make modest pans and zooms reuse the same sampled region.
  return Math.min(1 / (slots - 1), 2 ** (Math.ceil(2 * Math.log2(span / (slots - 3))) / 2));
}

export function gridForBounds(bounds: LngLatBounds): WeatherGrid {
  const topLeft = MercatorCoordinate.fromLngLat([bounds.getWest(), clampedLat(bounds.getNorth())]);
  const bottomRight = MercatorCoordinate.fromLngLat([bounds.getEast(), clampedLat(bounds.getSouth())]);
  const dx = decimalStep(bottomRight.x - topLeft.x, COLUMNS);
  const dy = decimalStep(bottomRight.y - topLeft.y, ROWS);
  const align = (a: number, b: number, step: number, count: number) =>
    Math.round(((a + b) / 2 - (count - 1) * step / 2) / step) * step;
  const west = align(topLeft.x, bottomRight.x, dx, COLUMNS);
  // The canvas source is anchored to one canonical tile, including when the viewport wraps.
  const x = west - Math.floor(west + dx * (COLUMNS - 1) / 2);
  const bottom = dy * (ROWS - 1);
  const y = Math.max(WORLD_EPSILON, Math.min(1 - bottom - WORLD_EPSILON, align(topLeft.y, bottomRight.y, dy, ROWS)));
  const east = x + dx * (COLUMNS - 1);
  const lngLat = (x: number, y: number) => new MercatorCoordinate(x, y, 0).toLngLat();
  return {
    key: [x, y, dx, dy].join("/"), x, y, dx, dy, aspect: (east - x) / bottom,
    coordinates: [lngLat(x, y).toArray(), lngLat(east, y).toArray(), lngLat(east, y + bottom).toArray(), lngLat(x, y + bottom).toArray()],
    locations: Array.from({ length: COLUMNS * ROWS }, (_, index) => {
      const { lat, lng } = lngLat(x + (index % COLUMNS) * dx, y + Math.floor(index / COLUMNS) * dy).wrap();
      return { lat, lng };
    }),
  };
}

interface WindVector { x: number; y: number }
export interface WeatherFrame {
  grid: WeatherGrid;
  values: (number | null)[];
  vectors: (WindVector | null)[];
}

const VARIABLES: Record<WeatherLayer, Field> = {
  precipitation: "precipitation", temperature: "temperature_2m", air: "us_aqi", wind: "wind_speed_10m",
};

export function weatherFrame(grid: WeatherGrid, data: FieldSeries[], layer: WeatherLayer, hour: number): WeatherFrame {
  // Open-Meteo timestamp labels the end of the accumulation interval.
  const time = layer === "precipitation" ? hour + HOUR : hour;
  const values = data.map((series) => series.get(time)?.[VARIABLES[layer]] ?? null);
  const vectors = layer === "wind" ? data.map((series, index) => {
    const direction = series.get(time)?.wind_direction_10m;
    const speed = values[index];
    if (direction == null || speed === null) return null;
    const angle = (direction + 180) * Math.PI / 180;
    return { x: Math.sin(angle) * speed, y: -Math.cos(angle) * speed };
  }) : [];
  return { grid, values, vectors };
}

function interpolate(values: (number | null)[], x: number, y: number) {
  if (x < 0 || y < 0 || x > COLUMNS - 1 || y > ROWS - 1) return null;
  const col = Math.min(COLUMNS - 2, Math.floor(x));
  const row = Math.min(ROWS - 2, Math.floor(y));
  const a = x - col;
  const b = y - row;
  const index = row * COLUMNS + col;
  const topLeft = values[index];
  const topRight = values[index + 1];
  const bottomLeft = values[index + COLUMNS];
  const bottomRight = values[index + COLUMNS + 1];
  const w0 = (1 - a) * (1 - b), w1 = a * (1 - b), w2 = (1 - a) * b, w3 = a * b;
  const weight = (topLeft === null ? 0 : w0) + (topRight === null ? 0 : w1) +
    (bottomLeft === null ? 0 : w2) + (bottomRight === null ? 0 : w3);
  return weight < 0.6 ? null : ((topLeft ?? 0) * w0 + (topRight ?? 0) * w1 + (bottomLeft ?? 0) * w2 + (bottomRight ?? 0) * w3) / weight;
}

export function sampleFrame(frame: WeatherFrame, place: LatLng) {
  const { grid } = frame;
  const point = MercatorCoordinate.fromLngLat([place.lng, clampedLat(place.lat)]);
  const mid = grid.x + grid.dx * (COLUMNS - 1) / 2;
  const x = (point.x + Math.round(mid - point.x) - grid.x) / grid.dx;
  const y = (point.y - grid.y) / grid.dy;
  return interpolate(frame.values, x, y);
}

export function fieldColor(layer: WeatherLayer, value: number): Color {
  const stops: Stop[] = LAYERS[layer].stops;
  if (layer === "air") value = Math.round(value);
  const upper = stops.findIndex(([at]) => value < at);
  if (upper === 0) return stops[0][1];
  if (upper === -1) return stops[stops.length - 1][1];
  const [a, from] = stops[upper - 1];
  if (layer === "air") return from;
  const [b, to] = stops[upper];
  const fraction = (value - a) / (b - a);
  return [from[0] + (to[0] - from[0]) * fraction, from[1] + (to[1] - from[1]) * fraction, from[2] + (to[2] - from[2]) * fraction];
}

export function drawField(canvas: HTMLCanvasElement, frame: WeatherFrame, layer: WeatherLayer) {
  const context = canvas.getContext("2d");
  if (!context) return;
  const { width, height } = canvas;
  context.clearRect(0, 0, width, height);
  const image = context.createImageData(width, height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const value = interpolate(frame.values, x / (width - 1) * (COLUMNS - 1), y / (height - 1) * (ROWS - 1));
      if (value === null || (layer === "precipitation" && value < .1)) continue;
      const [r, g, b] = fieldColor(layer, value);
      const offset = (y * width + x) * 4;
      image.data[offset] = r;
      image.data[offset + 1] = g;
      image.data[offset + 2] = b;
      let opacity = 174;
      if (layer === "precipitation") opacity = 100 + Math.min(140, Math.sqrt(value) * 45);
      if (layer === "air") opacity = 58 + Math.min(145, value * .86);
      image.data[offset + 3] = opacity;
    }
  }
  context.putImageData(image, 0, 0);
}

export function windMarks(frame: WeatherFrame, width: number, height: number) {
  const u = frame.vectors.map((vector) => vector?.x ?? null);
  const v = frame.vectors.map((vector) => vector?.y ?? null);
  const marks: { x: number; y: number; u: number; v: number; speed: number; phase: number }[] = [];
  const random = (seed: number) => (Math.sin(seed * 78.233) * 43758.5453) % 1;
  for (let row = 1; row < height / 14; row++) {
    for (let col = 1; col < width / 16; col++) {
      const seed = row * 97 + col;
      const x = col * 16 + random(seed) * 6;
      const y = row * 14 + random(seed + 11) * 5;
      const dx = interpolate(u, x / width * (COLUMNS - 1), y / height * (ROWS - 1));
      const dy = interpolate(v, x / width * (COLUMNS - 1), y / height * (ROWS - 1));
      if (dx === null || dy === null) continue;
      const speed = Math.hypot(dx, dy);
      if (speed < 1) continue;
      marks.push({ x, y, u: dx / speed, v: dy / speed, speed, phase: Math.abs(random(seed + 41)) });
    }
  }
  return marks;
}
