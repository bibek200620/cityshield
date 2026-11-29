import type { LatLng } from "../api/client";

const FORECAST = "https://api.open-meteo.com/v1/forecast";
const AIR_QUALITY = "https://air-quality-api.open-meteo.com/v1/air-quality";
const GEOCODING = "https://geocoding-api.open-meteo.com/v1/search";

export const HOUR = 3600;
export const WEATHER_FIELDS = ["precipitation", "temperature_2m", "wind_speed_10m", "wind_direction_10m"] as const;
export const AIR_FIELDS = ["us_aqi"] as const;
export type Field = typeof WEATHER_FIELDS[number] | typeof AIR_FIELDS[number];

export interface WeatherPlace extends LatLng {
  name: string;
  region: string;
}

export const WEATHER_PLACES: WeatherPlace[] = [
  { name: "Bengaluru", region: "Karnataka, India", lat: 12.9716, lng: 77.5946 },
  { name: "Mumbai", region: "Maharashtra, India", lat: 19.076, lng: 72.8777 },
  { name: "New Delhi", region: "Delhi, India", lat: 28.6139, lng: 77.209 },
  { name: "Chennai", region: "Tamil Nadu, India", lat: 13.0827, lng: 80.2707 },
];

const CURRENT = [
  "temperature_2m", "apparent_temperature", "weather_code", "is_day", "relative_humidity_2m",
  "pressure_msl", "wind_speed_10m", "wind_direction_10m", "wind_gusts_10m", "visibility", "uv_index",
] as const;
const DAILY = [
  "weather_code", "temperature_2m_max", "temperature_2m_min", "precipitation_probability_max",
  "precipitation_sum", "sunrise", "sunset", "uv_index_max",
] as const;

type Values<T extends string> = Record<T, number | null>;
export type DailyWeather = Values<typeof DAILY[number]> & { time: number };
export interface PointWeather {
  timezone: string;
  time: number;
  current: Values<typeof CURRENT[number]>;
  days: DailyWeather[];
}

export type FieldSeries = Map<number, Values<Field>>;

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function number(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function values<K extends string>(keys: readonly K[], get: (key: K) => unknown): Values<K> {
  return Object.fromEntries(keys.map((key) => [key, number(get(key))])) as Values<K>;
}

function at(value: unknown, index: number): unknown {
  return Array.isArray(value) ? value[index] : undefined;
}

async function providerRequest(endpoint: string, params: URLSearchParams, signal: AbortSignal): Promise<unknown> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal.aborted) abort();
  signal.addEventListener("abort", abort, { once: true });
  const timeout = window.setTimeout(abort, 15_000);
  try {
    const response = await fetch(`${endpoint}?${params}`, { signal: controller.signal });
    if (!response.ok) throw new Error(`Weather provider returned ${response.status}`);
    return await response.json();
  } finally {
    window.clearTimeout(timeout);
    signal.removeEventListener("abort", abort);
  }
}

function pointParams(place: LatLng) {
  return new URLSearchParams({ latitude: place.lat.toFixed(4), longitude: place.lng.toFixed(4), timeformat: "unixtime" });
}

export async function loadPointWeather(place: LatLng, signal: AbortSignal): Promise<PointWeather> {
  const params = pointParams(place);
  params.set("timezone", "auto");
  params.set("current", CURRENT.join(","));
  params.set("daily", DAILY.join(","));
  params.set("forecast_days", "10");
  const payload = object(await providerRequest(FORECAST, params, signal));
  const current = object(payload.current);
  const daily = object(payload.daily);
  const time = number(current.time);
  const timezone = text(payload.timezone);
  if (time === null || !timezone || number(current.temperature_2m) === null || !Array.isArray(daily.time)) {
    throw new Error("Incomplete point forecast");
  }
  // Validate the provider's time zone before passing it to the formatters in the UI.
  new Intl.DateTimeFormat("en-IN", { timeZone: timezone });
  return {
    timezone,
    time,
    current: values(CURRENT, (key) => current[key]),
    days: daily.time.flatMap((value: unknown, index: number) => {
      const time = number(value);
      return time === null ? [] : [{ time, ...values(DAILY, (key) => at(daily[key], index)) }];
    }),
  };
}

export async function loadPointAirQuality(place: LatLng, signal: AbortSignal) {
  const params = pointParams(place);
  params.set("current", "us_aqi");
  const payload = object(await providerRequest(AIR_QUALITY, params, signal));
  const value = number(object(payload.current).us_aqi);
  if (value === null) throw new Error("Missing point air quality");
  return value;
}

export async function loadField(locations: LatLng[], air: boolean, signal: AbortSignal): Promise<FieldSeries[]> {
  const fields = air ? AIR_FIELDS : WEATHER_FIELDS;
  const params = new URLSearchParams({
    latitude: locations.map(({ lat }) => lat.toFixed(4)).join(","),
    longitude: locations.map(({ lng }) => lng.toFixed(4)).join(","),
    timeformat: "unixtime",
    hourly: fields.join(","),
    forecast_hours: air ? "1" : "14",
    past_hours: air ? "1" : "4",
  });
  if (!air) {
    params.set("cell_selection", "nearest");
    params.set("elevation", locations.map(() => "nan").join(","));
  }
  const payload = await providerRequest(air ? AIR_QUALITY : FORECAST, params, signal);
  const rows: unknown[] = Array.isArray(payload) ? payload : [payload];
  if (rows.length !== locations.length) throw new Error("Incomplete weather grid");
  const series = rows.map((entry): FieldSeries => {
    const hourly = object(object(entry).hourly);
    const times: unknown[] = Array.isArray(hourly.time) ? hourly.time : [];
    const units = object(object(entry).hourly_units);
    const expected = { precipitation: "mm", temperature_2m: "°C", wind_speed_10m: "km/h", wind_direction_10m: "°", us_aqi: "USAQI" };
    if (units.time !== "unixtime" || fields.some((key) => units[key] !== expected[key])) return new Map();
    const result: FieldSeries = new Map();
    times.forEach((timestamp, index) => {
      const time = number(timestamp);
      if (time === null) return;
      result.set(time, values([...WEATHER_FIELDS, ...AIR_FIELDS], (key) => at(hourly[key], index)));
    });
    return result;
  });
  if (!series.some((point) => point.size > 0)) throw new Error("Missing weather grid data");
  return series;
}

export async function searchWeatherPlaces(query: string, signal: AbortSignal): Promise<WeatherPlace[]> {
  const payload = object(await providerRequest(GEOCODING, new URLSearchParams({ name: query, count: "6", language: "en" }), signal));
  const results: unknown[] = Array.isArray(payload.results) ? payload.results : [];
  return results.flatMap((result) => {
    const item = object(result);
    const lat = number(item.latitude);
    const lng = number(item.longitude);
    const name = text(item.name);
    if (lat === null || lng === null || Math.abs(lat) > 85 || Math.abs(lng) > 180 || !name) return [];
    return [{ lat, lng, name, region: [...new Set([text(item.admin1), text(item.country)].filter(Boolean))].join(", ") }];
  });
}
