import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import type { LatLng } from "../api/client";
import Icon from "../components/Icon";
import WeatherForecast from "./WeatherForecast";
import { WeatherLocations, WeatherSearch } from "./WeatherLocations";
import WeatherMap from "./WeatherMap";
import { HOUR, loadField, loadPointAirQuality, loadPointWeather, WEATHER_PLACES, type FieldSeries, type WeatherPlace } from "./weatherData";
import { airCategory, LAYERS, sampleFrame, weatherFrame, type WeatherGrid, type WeatherLayer } from "./weatherField";
import { useWeatherResource } from "./useWeatherResource";
import "./weather-page.css";

const LAYER_ORDER = ["precipitation", "temperature", "air", "wind"] as const;
const FIELD_CACHE_LIMIT = 1_500;
const currentHour = () => Math.floor(Date.now() / (HOUR * 1000)) * HOUR;

function Legend({ layer }: { layer: WeatherLayer }) {
  const { stops, legend, unit } = LAYERS[layer];
  const colors = stops.map(([, color]) => `rgb(${color.join(",")})`);
  return <div className="wx-legend" aria-label={`${LAYERS[layer].name} scale in ${unit}`}>
    <strong>{unit}</strong>
    <div className="wx-legend-samples">
      <div className="wx-legend-colors" aria-hidden="true" style={layer === "air" ? undefined : { background: `linear-gradient(90deg, ${colors.join(",")})` }}>
        {layer === "air" && colors.map((color) => <i key={color} style={{ backgroundColor: color }} />)}
      </div>
      <div className="wx-legend-labels">{legend.map((label) => <span key={label}>{label}</span>)}</div>
    </div>
  </div>;
}

function Timeline({ offset, range, playing, disabled, time, onSeek, onRange, onPlay }: {
  offset: number; range: 1 | 12; playing: boolean; disabled: boolean; time: string;
  onSeek: (offset: number) => void; onRange: (range: 1 | 12) => void; onPlay: () => void;
}) {
  const start = range === 12 ? -3 : 0;
  return <div className="wx-timeline">
    <button type="button" className="wx-icon-button wx-play" title={playing ? "Pause forecast" : "Play forecast"}
      aria-label={playing ? "Pause forecast" : "Play forecast"} disabled={disabled} onClick={onPlay}>
      <Icon name={playing ? "pause" : "play"} />
    </button>
    <div className="wx-timeline-content">
      <div className="wx-timeline-header">
        <div><strong>Forecast timeline</strong><span>{offset === 0 ? "Now · " : ""}{time}</span></div>
        <div className="wx-range" role="group" aria-label="Forecast range">
          <button type="button" aria-pressed={range === 1} onClick={() => onRange(1)}>1h</button>
          <button type="button" aria-pressed={range === 12} onClick={() => onRange(12)}>12h</button>
        </div>
      </div>
      <input type="range" min={start} max={range} value={offset} step={1} aria-label="Forecast hour" aria-valuetext={time}
        disabled={disabled} onChange={(event) => onSeek(event.target.valueAsNumber)} />
      <div className="wx-timeline-labels" aria-hidden="true">
        {(range === 12 ? ["−3h", "Now", "+3h", "+6h", "+9h", "+12h"] : ["Now", "+1h"]).map((label) => <span key={label}>{label}</span>)}
      </div>
    </div>
  </div>;
}

export default function WeatherPage() {
  const [place, setPlace] = useState(WEATHER_PLACES[0]);
  const [cameraTarget, setCameraTarget] = useState<LatLng | null>(null);
  const [locating, setLocating] = useState(false);
  const [locationError, setLocationError] = useState("");
  const locateRequest = useRef(0);
  const [layer, setLayer] = useState<WeatherLayer>("temperature");
  const [grid, setGrid] = useState<WeatherGrid | null>(null);
  const [hour, setHour] = useState(currentHour);
  const [offset, setOffset] = useState(0);
  const [range, setRange] = useState<1 | 12>(12);
  const [playing, setPlaying] = useState(false);
  const [animateWind, setAnimateWind] = useState(true);
  const fieldCache = useRef(new Map<string, FieldSeries>());

  useEffect(() => {
    const previousTitle = document.title;
    document.title = "CityShield · Weather";
    const update = () => setHour(currentHour());
    const timer = window.setInterval(update, 30_000);
    document.addEventListener("visibilitychange", update);
    return () => {
      document.title = previousTitle;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", update);
      locateRequest.current = 0;
    };
  }, []);

  const air = layer === "air";
  const hasTimeline = layer === "precipitation" || layer === "wind";
  const fieldKey = grid ? `${hour}/${air}/${grid.key}` : null;
  const loadMap = useCallback(async (signal: AbortSignal) => {
    if (!grid) return [];
    const cache = fieldCache.current;
    // Adjacent grids share coordinates. Request only the newly visible samples when panning.
    const samples = grid.locations.map((location) => ({
      location, key: `${hour}/${air}/${location.lat.toFixed(4)},${location.lng.toFixed(4)}`,
    }));
    const missing = samples.filter(({ key }) => !cache.has(key));
    const loaded = missing.length ? await loadField(missing.map(({ location }) => location), air, signal) : [];
    const fresh = new Map(missing.map(({ key }, index) => [key, loaded[index]]));
    const field = samples.map(({ key }) => {
      const sample = fresh.get(key) ?? cache.get(key);
      if (sample === undefined) throw new Error("Weather grid sample unavailable");
      return sample;
    });
    if (!signal.aborted) {
      for (const [key, sample] of fresh) if (sample.size > 0) cache.set(key, sample);
      for (const key of cache.keys()) {
        if (cache.size <= FIELD_CACHE_LIMIT) break;
        cache.delete(key);
      }
    }
    return field;
  }, [grid, air, hour]);
  const field = useWeatherResource(fieldKey, loadMap, 270);
  const placeKey = `${place.lat},${place.lng}/${hour}`;
  const { lat, lng } = place;
  const loadForecast = useCallback((signal: AbortSignal) => loadPointWeather({ lat, lng }, signal), [lat, lng]);
  const loadAir = useCallback((signal: AbortSignal) => loadPointAirQuality({ lat, lng }, signal), [lat, lng]);
  const forecast = useWeatherResource(placeKey, loadForecast);
  const pointAir = useWeatherResource(placeKey, loadAir);

  const frameHour = hour + (hasTimeline ? offset * HOUR : 0);
  const frame = useMemo(() => {
    if (!grid || !field.data) return null;
    return weatherFrame(grid, field.data, layer, frameHour);
  }, [grid, field.data, layer, frameHour]);
  const available = frame?.values.some((value) => value !== null) ?? false;
  const partial = available && frame?.values.some((value) => value === null);
  const time = new Intl.DateTimeFormat("en-IN", {
    weekday: "short", hour: "numeric", minute: "2-digit", timeZone: forecast.data?.timezone,
  }).format(frameHour * 1000);

  useEffect(() => {
    if (!playing || !hasTimeline || !field.data) return;
    const timer = window.setInterval(() => {
      setOffset((value) => value >= range ? (range === 12 ? -3 : 0) : value + 1);
    }, 850);
    return () => window.clearInterval(timer);
  }, [playing, hasTimeline, range, field.data]);

  const onGridChange = useCallback((next: WeatherGrid) => setGrid((old) => old?.key === next.key ? old : next), []);
  const selectPlace = useCallback((next: WeatherPlace, moveCamera = true) => {
    locateRequest.current++;
    setLocating(false);
    setLocationError("");
    setPlace(next);
    if (moveCamera) setCameraTarget({ lat: next.lat, lng: next.lng });
  }, []);
  const pickPoint = useCallback((point: LatLng) => {
    const lat = Number(point.lat.toFixed(4));
    const lng = Number(point.lng.toFixed(4));
    selectPlace({ lat, lng, name: "Selected point", region: `${lat.toFixed(2)}°, ${lng.toFixed(2)}°` }, false);
  }, [selectPlace]);

  function useCurrentLocation() {
    if (!navigator.geolocation) {
      setLocationError("Location access is unavailable in this browser.");
      return;
    }
    const attempt = ++locateRequest.current;
    setLocationError("");
    setLocating(true);
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      if (locateRequest.current !== attempt) return;
      selectPlace({ lat: coords.latitude, lng: coords.longitude, name: "Current location", region: "Device location" });
    }, (error) => {
      if (locateRequest.current !== attempt) return;
      setLocating(false);
      setLocationError(error.code === 1 ? "Location access was denied. Search for a city instead." : "Your location couldn’t be determined. Try again or search for a city.");
    }, { timeout: 10_000, maximumAge: 120_000 });
  }

  const sample = frame ? sampleFrame(frame, place) : null;
  const marker = sample === null ? null : layer === "temperature" ? `${Math.round(sample)}°C`
    : layer === "air" ? `${Math.round(sample)} AQI` : layer === "precipitation" ? `${sample.toFixed(1)} mm/h` : `${Math.round(sample)} km/h`;
  const layerDescription = LAYERS[layer].description;

  return (
    <div className="wx-page">
      <header className="wx-header">
        <div className="wx-header-inner">
          <div className="wx-brand"><img src="/cityshield.svg" alt="" width="26" height="26" /><span>CityShield</span></div>
          <WeatherSearch onSelect={selectPlace} />
          <div className="wx-header-actions">
            <button type="button" className="wx-icon-button" aria-label="Use my location" title="Use my location"
              disabled={locating} onClick={useCurrentLocation}><Icon name="locate" /></button>
            <Link className="wx-atlas-link" to="/"><Icon name="back" /> Atlas</Link>
          </div>
        </div>
        {(locating || locationError) && <p className="wx-location-status" role="status">{locating ? "Finding your location…" : locationError}</p>}
      </header>

      <main className="wx-main">
        <div className="wx-title"><h1>Weather</h1><p>Search for a city or pick a point on the map.</p></div>
        <div className="wx-layout">
          <section className="wx-map-panel" aria-label="Weather layers and forecast map">
            <div className="wx-layer-control" role="radiogroup" aria-label="Weather layer">
              {LAYER_ORDER.map((option) => (
                <label key={option} className="wx-layer-option">
                  <input type="radio" className="wx-sr-only" name="weather-layer" value={option} checked={layer === option}
                    onChange={() => { setLayer(option); setPlaying(false); }} />
                  <span><Icon name={LAYERS[option].icon} />{LAYERS[option].name}</span>
                </label>
              ))}
            </div>
            <WeatherMap layer={layer} frame={available ? frame : null} animateWind={animateWind} place={place}
              cameraTarget={cameraTarget} markerValue={marker} onGridChange={onGridChange} onPick={pickPoint} />
            <div className="wx-map-info">
              <div className="wx-map-info-header">
                <Legend layer={layer} />
                {layer === "wind" && available && <button type="button" className="wx-link-button wx-motion"
                  onClick={() => setAnimateWind((value) => !value)}><Icon name={animateWind ? "pause" : "play"} />{animateWind ? "Pause wind motion" : "Animate wind"}</button>}
              </div>
              <div className="wx-map-description">
                <p>{layerDescription}</p>
                {marker && <p className="wx-map-sample"><strong>{place.name}</strong> <span>{marker}{layer === "air" && sample !== null ? ` · ${airCategory(Math.round(sample))}` : ""}</span></p>}
                {(!grid || field.loading) && <p className="wx-layer-status" role="status">Loading {LAYERS[layer].name.toLowerCase()} layer…</p>}
                {field.error && <p className="wx-layer-status" role="status">Weather layer unavailable. <button type="button" onClick={field.retry}>Retry layer</button></p>}
                {partial && <p className="wx-layer-status">Some samples are unavailable in this view.</p>}
                {field.data && !available && <p className="wx-layer-status" role="status">No model data for this hour and view.</p>}
              </div>
              {hasTimeline && <Timeline offset={offset} range={range} playing={playing} disabled={!field.data} time={time}
                onSeek={(value) => { setPlaying(false); setOffset(value); }}
                onRange={(value) => { setPlaying(false); setRange(value); setOffset((old) => value === 1 ? Math.max(0, Math.min(1, old)) : old); }}
                onPlay={() => { if (!playing && offset === range) setOffset(range === 12 ? -3 : 0); setPlaying(!playing); }} />}
            </div>
          </section>

          <aside className="wx-sidebar" aria-label="Local weather">
            <WeatherLocations place={place} onSelect={selectPlace} />
            <WeatherForecast place={place} forecast={forecast.data} forecastError={forecast.error} retryForecast={forecast.retry}
              aqi={pointAir.data} airError={pointAir.error} retryAir={pointAir.retry} />
          </aside>
        </div>
        <footer className="wx-footer">
          <span>Forecast data from <a href="https://open-meteo.com/">Open-Meteo</a> · Air quality from <a href="https://atmosphere.copernicus.eu/">Copernicus Atmosphere Monitoring Service (CAMS)</a></span>
          <span>Map layers show sampled model estimates.</span>
        </footer>
      </main>
    </div>
  );
}
