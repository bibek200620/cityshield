import { useEffect, useRef, useState } from "react";
import maplibregl, { type CanvasSource, type Map as MapInstance } from "maplibre-gl";
import type { LatLng } from "../api/client";
import Icon from "../components/Icon";
import { drawField, gridForBounds, windMarks, type WeatherFrame, type WeatherGrid, type WeatherLayer } from "./weatherField";
import type { WeatherPlace } from "./weatherData";

const BASEMAP = "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json";
const FIELD_SOURCE = "cityshield-weather-field";
const INDIA: maplibregl.LngLatBoundsLike = [[67, 6], [98, 35]];
const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)");

function drawWind(canvas: HTMLCanvasElement, background: HTMLCanvasElement, frame: WeatherFrame, animate: boolean) {
  const context = canvas.getContext("2d");
  if (!context) return () => {};
  const marks = windMarks(frame, canvas.width, canvas.height);
  let request = 0;
  let lastFrame = -Infinity;

  function paint(time: number) {
    if (!context) return;
    if (time - lastFrame >= 40) {
      lastFrame = time;
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(background, 0, 0);
      context.lineWidth = .55;
      context.lineCap = "round";
      for (const { x, y, u, v, speed, phase } of marks) {
        const cycle = (time * (.00065 + Math.min(speed, 70) * .000008) + phase) % 1;
        const offset = animate ? (cycle - .5) * Math.min(22, 5 + speed * .6) : 0;
        const headX = x + u * offset, headY = y + v * offset;
        const length = Math.min(9, 2.5 + speed * .15);
        const alpha = animate ? .14 + .6 * Math.sin(cycle * Math.PI) : .65;
        context.strokeStyle = `rgba(225, 249, 255, ${alpha})`;
        context.beginPath();
        context.moveTo(headX - u * length, headY - v * length);
        context.lineTo(headX, headY);
        if (!animate) {
          context.lineTo(headX - u * 2.5 - v * 1.7, headY - v * 2.5 + u * 1.7);
          context.moveTo(headX, headY);
          context.lineTo(headX - u * 2.5 + v * 1.7, headY - v * 2.5 - u * 1.7);
        }
        context.stroke();
      }
    }
    if (animate) request = window.requestAnimationFrame(paint);
  }
  paint(performance.now());
  return () => window.cancelAnimationFrame(request);
}

interface WeatherMapProps {
  layer: WeatherLayer;
  frame: WeatherFrame | null;
  animateWind: boolean;
  place: WeatherPlace;
  cameraTarget: LatLng | null;
  markerValue: string | null;
  onGridChange: (grid: WeatherGrid) => void;
  onPick: (point: LatLng) => void;
}

export default function WeatherMap({ layer, frame, animateWind, place, cameraTarget, markerValue, onGridChange, onPick }: WeatherMapProps) {
  const container = useRef<HTMLDivElement>(null);
  const activeMap = useRef<MapInstance | null>(null);
  const marker = useRef<maplibregl.Marker | null>(null);
  const [map, setMap] = useState<MapInstance | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!container.current) return;
    let instance: MapInstance;
    try {
      instance = new maplibregl.Map({
        container: container.current,
        style: BASEMAP,
        bounds: INDIA,
        fitBoundsOptions: { padding: 30, duration: 0 },
        minZoom: 2.5,
        maxZoom: 13,
        maxPitch: 0,
        dragRotate: false,
        touchPitch: false,
        cooperativeGestures: true,
        attributionControl: { compact: true },
      });
    } catch {
      setError(true);
      return;
    }

    activeMap.current = instance;
    instance.touchZoomRotate.disableRotation();
    const mapCanvas = instance.getCanvas();
    mapCanvas.setAttribute("aria-label", "Interactive weather map");
    mapCanvas.setAttribute("aria-description", "Pan with the arrow keys. Press Enter to select the center of the map.");
    instance.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    const position = () => onGridChange(gridForBounds(instance.getBounds()));
    const pick = (event: maplibregl.MapMouseEvent) => {
      const { lng, lat } = event.lngLat.wrap();
      onPick({ lng, lat });
    };
    const pickCenter = (event: KeyboardEvent) => {
      if (event.key !== "Enter") return;
      const { lng, lat } = instance.getCenter().wrap();
      onPick({ lng, lat });
    };
    const loaded = () => setMap(instance);
    const failed = () => {
      if (!instance.getStyle()?.layers?.length) setError(true);
    };
    instance.on("load", loaded);
    instance.on("error", failed);
    instance.on("moveend", position);
    instance.on("click", pick);
    mapCanvas.addEventListener("keydown", pickCenter);
    position();
    return () => {
      instance.off("load", loaded);
      instance.off("error", failed);
      instance.off("moveend", position);
      instance.off("click", pick);
      mapCanvas.removeEventListener("keydown", pickCenter);
      activeMap.current = null;
      instance.remove();
      setMap(null);
    };
  }, [attempt, onGridChange, onPick]);

  useEffect(() => {
    if (!map || activeMap.current !== map || !cameraTarget) return;
    map.easeTo({ center: [cameraTarget.lng, cameraTarget.lat], zoom: 6, duration: reducedMotion().matches ? 0 : 400 });
  }, [map, cameraTarget]);

  useEffect(() => {
    if (!map || activeMap.current !== map) return;
    const element = document.createElement("div");
    element.className = "wx-map-marker";
    element.setAttribute("aria-hidden", "true");
    const instance = new maplibregl.Marker({ element, anchor: "bottom" }).setLngLat([0, 0]).addTo(map);
    marker.current = instance;
    return () => {
      instance.remove();
      marker.current = null;
    };
  }, [map]);

  useEffect(() => {
    if (!marker.current) return;
    marker.current.setLngLat([place.lng, place.lat]);
    marker.current.getElement().textContent = markerValue ?? place.name;
  }, [map, place, markerValue]);

  useEffect(() => {
    if (!map || activeMap.current !== map || !frame) return;
    const canvas = document.createElement("canvas");
    const { aspect } = frame.grid;
    canvas.width = Math.max(40, Math.round(380 * Math.min(1, aspect)));
    canvas.height = Math.max(40, Math.round(380 * Math.min(1, 1 / aspect)));
    drawField(canvas, frame, layer);

    const media = reducedMotion();
    const insertBefore = map.getStyle().layers.find(({ type }) => type === "symbol")?.id;
    map.addSource(FIELD_SOURCE, { type: "canvas", canvas, coordinates: frame.grid.coordinates, animate: false });
    map.addLayer({ id: FIELD_SOURCE, source: FIELD_SOURCE, type: "raster", paint: { "raster-fade-duration": 0 } }, insertBefore);

    const source = map.getSource<CanvasSource>(FIELD_SOURCE);
    let stopWind: (() => void) | undefined;
    let pauseOnRender = false;
    const pauseSource = () => source?.pause();
    const syncWind = () => {
      stopWind?.();
      if (pauseOnRender) map.off("render", pauseSource);
      const moving = animateWind && !media.matches && !document.hidden;
      source?.play();
      stopWind = drawWind(canvas, background, frame, moving);
      pauseOnRender = !moving;
      if (pauseOnRender) map.once("render", pauseSource);
    };
    const background = document.createElement("canvas");
    if (layer === "wind") {
      background.width = canvas.width;
      background.height = canvas.height;
      background.getContext("2d")?.drawImage(canvas, 0, 0);
      syncWind();
      media.addEventListener("change", syncWind);
      document.addEventListener("visibilitychange", syncWind);
    }

    return () => {
      stopWind?.();
      map.off("render", pauseSource);
      media.removeEventListener("change", syncWind);
      document.removeEventListener("visibilitychange", syncWind);
      // The map may already be removed by the parent effect during navigation.
      if (activeMap.current !== map) return;
      if (map.getLayer(FIELD_SOURCE)) map.removeLayer(FIELD_SOURCE);
      if (map.getSource(FIELD_SOURCE)) map.removeSource(FIELD_SOURCE);
    };
  }, [map, frame, layer, animateWind]);

  return (
    <div className="wx-map-area">
      <div ref={container} className="wx-map" />
      {error ? (
        <div className="wx-map-message" role="status">
          <span>The basemap couldn’t load.</span>
          <button type="button" onClick={() => { setError(false); setAttempt((value) => value + 1); }}>Retry map</button>
        </div>
      ) : map && (
        <button type="button" className="wx-region-button" title="Fit India in view" aria-label="Fit India in view"
          onClick={() => map.fitBounds(INDIA, { padding: 30, duration: reducedMotion().matches ? 0 : 400 })}>
          <Icon name="extent" />
        </button>
      )}
    </div>
  );
}
