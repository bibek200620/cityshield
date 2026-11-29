import { useCallback, useRef, useState } from "react";
import Icon from "../components/Icon";
import { searchWeatherPlaces, WEATHER_PLACES, type WeatherPlace } from "./weatherData";
import { useWeatherResource } from "./useWeatherResource";

const STORAGE_KEY = "cityshield-weather-places";
const MAX_SAVED = 8;

function samePlace(a: WeatherPlace, b: WeatherPlace) {
  return a.lat.toFixed(2) === b.lat.toFixed(2) && a.lng.toFixed(2) === b.lng.toFixed(2);
}

function savedLocations(): WeatherPlace[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    if (!Array.isArray(stored)) return [];
    return stored.filter((item): item is WeatherPlace => item && typeof item.name === "string" &&
      typeof item.region === "string" && Number.isFinite(item.lat) && Math.abs(item.lat) <= 85 &&
      Number.isFinite(item.lng) && Math.abs(item.lng) <= 180).slice(0, MAX_SAVED);
  } catch {
    return [];
  }
}

export function WeatherSearch({ onSelect }: { onSelect: (place: WeatherPlace) => void }) {
  const search = useRef<HTMLInputElement>(null);
  const [input, setInput] = useState("");
  const [open, setOpen] = useState(false);
  const query = input.trim();
  const load = useCallback((signal: AbortSignal) => searchWeatherPlaces(query, signal), [query]);
  const { data, error, loading, retry } = useWeatherResource(open && query.length >= 2 ? query : null, load, 300);
  const showResults = open && query.length >= 2;

  function choose(place: WeatherPlace) {
    onSelect(place);
    search.current?.focus();
    setInput("");
    setOpen(false);
  }

  return (
    <div className="wx-search" role="search" onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }} onKeyDown={(event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        search.current?.focus();
        setOpen(false);
      }
    }}>
      <div className="wx-search-input">
        <Icon name="search" />
        <input ref={search} aria-label="Search for a city" type="search" placeholder="Search for a city" value={input}
          autoComplete="off" maxLength={80} onFocus={() => setOpen(true)}
          onChange={(event) => { setInput(event.target.value); setOpen(true); }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && showResults && data?.length === 1) {
              choose(data[0]);
            }
            if (event.key === "ArrowDown" && showResults) {
              const button = event.currentTarget.closest(".wx-search")?.querySelector<HTMLButtonElement>(".wx-search-results button");
              if (button) { event.preventDefault(); button.focus(); }
            }
          }} />
      </div>
      {showResults && <div className="wx-search-results" aria-label="City search results">
        {loading && <p role="status">Searching for cities…</p>}
        {error && <p role="status">City search is unavailable. <button type="button" onClick={retry}>Try again</button></p>}
        {data?.length === 0 && <p role="status">No matching cities.</p>}
        {data && data.length > 0 && <ul>
          {data.map((place) => <li key={`${place.lat},${place.lng}`}>
            <button type="button" onClick={() => choose(place)}>
              <Icon name="location" /><span>{place.name}<small>{place.region}</small></span>
            </button>
          </li>)}
        </ul>}
      </div>}
    </div>
  );
}

export function WeatherLocations({ place, onSelect }: { place: WeatherPlace; onSelect: (place: WeatherPlace) => void }) {
  const [saved, setSaved] = useState(savedLocations);
  const starter = WEATHER_PLACES.some((city) => samePlace(city, place));
  const bookmarked = saved.some((city) => samePlace(city, place));
  const label = bookmarked ? "Remove saved location" : "Save location";

  function toggleSaved() {
    const next = bookmarked ? saved.filter((city) => !samePlace(city, place)) : [...saved, place];
    setSaved(next);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { /* The current session still retains the list. */ }
  }

  return (
    <section className="wx-locations" aria-labelledby="wx-locations-heading">
      <div className="wx-locations-heading">
        <h2 id="wx-locations-heading">Locations</h2>
        {!starter && <button type="button" className="wx-link-button" aria-label={label} title={label}
          aria-pressed={bookmarked} disabled={!bookmarked && saved.length >= MAX_SAVED} onClick={toggleSaved}>
          <Icon name="bookmark" />{bookmarked ? "Saved" : "Save"}
        </button>}
      </div>
      <div className="wx-location-list">
        {[...WEATHER_PLACES, ...saved].map((city) => <button type="button" key={`${city.lat},${city.lng}`}
          aria-pressed={samePlace(city, place)} onClick={() => onSelect(city)}>{city.name}</button>)}
      </div>
      {!starter && !bookmarked && saved.length >= MAX_SAVED && <p>Remove a saved location to add another.</p>}
    </section>
  );
}
