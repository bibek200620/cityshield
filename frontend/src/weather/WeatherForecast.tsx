import Icon from "../components/Icon";
import { condition } from "../map/weatherCondition";
import type { DailyWeather, PointWeather, WeatherPlace } from "./weatherData";
import { airCategory, fieldColor } from "./weatherField";

const rounded = (value: number | null | undefined, unit: string) => value == null ? "—" : `${Math.round(value)}${unit}`;
const localTime = (stamp: number, timezone: string) => new Intl.DateTimeFormat("en-IN", {
  timeZone: timezone, hour: "numeric", minute: "2-digit",
}).format(stamp * 1000);

function DailyForecast({ days, timezone }: { days: DailyWeather[]; timezone: string }) {
  const weekday = new Intl.DateTimeFormat("en-IN", { weekday: "short", timeZone: timezone });
  const temperatures = days.flatMap((day) => [day.temperature_2m_min, day.temperature_2m_max]).filter((value) => value !== null);
  const start = Math.min(...temperatures);
  const spread = Math.max(1, Math.max(...temperatures) - start);

  return (
    <section className="wx-daily" aria-labelledby="wx-daily-heading">
      <h2 id="wx-daily-heading">10-day forecast</h2>
      {days.length === 0 ? <p>Daily forecasts are unavailable.</p> : <ul>
        {days.map((day, index) => {
          const { icon, label } = condition(day.weather_code);
          const low = day.temperature_2m_min;
          const high = day.temperature_2m_max;
          return <li key={day.time}>
            <span className="wx-day-label">{index === 0 ? "Today" : weekday.format(day.time * 1000)}</span>
            <span className="wx-day-icon" title={label}>
              <Icon name={icon} /><span className="wx-sr-only">{label}</span>
            </span>
            <span className="wx-day-rain" aria-label={day.precipitation_probability_max === null ? "Chance of precipitation unavailable" : `${day.precipitation_probability_max}% chance of precipitation`}>
              {rounded(day.precipitation_probability_max, "%")}
            </span>
            <span className="wx-day-low" aria-label={`Low ${rounded(low, "°C")}`}>{rounded(low, "°")}</span>
            <span className="wx-day-track" aria-hidden="true">{low !== null && high !== null &&
              <span style={{ left: `${(low - start) / spread * 100}%`, width: `${Math.max(0, high - low) / spread * 100}%` }} />}
            </span>
            <span className="wx-day-high" aria-label={`High ${rounded(high, "°C")}`}>{rounded(high, "°")}</span>
          </li>;
        })}
      </ul>}
    </section>
  );
}

export default function WeatherForecast({ place, forecast, forecastError, retryForecast, aqi, airError, retryAir }: {
  place: WeatherPlace;
  forecast: PointWeather | null;
  forecastError: boolean;
  retryForecast: () => void;
  aqi: number | null;
  airError: boolean;
  retryAir: () => void;
}) {
  const current = forecast?.current;
  const today = forecast?.days[0];
  const sky = condition(current?.weather_code, current?.is_day);
  const windDirection = current?.wind_direction_10m;
  const windFrom = windDirection == null ? "" : `${["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(windDirection / 45) % 8]} `;
  const details = forecast && current ? [
    { title: "Feels like", value: rounded(current.apparent_temperature, "°C") },
    { title: "Wind", value: `${windFrom}${rounded(current.wind_speed_10m, " km/h")}`, sub: `Gusts ${rounded(current.wind_gusts_10m, " km/h")}` },
    { title: "Humidity", value: rounded(current.relative_humidity_2m, "%") },
    { title: "UV index", value: rounded(current.uv_index, ""), sub: `Today's high ${rounded(today?.uv_index_max, "")}` },
    { title: "Precipitation today", value: rounded(today?.precipitation_sum, " mm") },
    { title: "Visibility", value: current.visibility === null ? "—" : rounded(current.visibility / 1000, " km") },
    { title: "Pressure", value: rounded(current.pressure_msl, " hPa") },
    { title: "Sunset", value: today?.sunset == null ? "—" : localTime(today.sunset, forecast.timezone),
      sub: today?.sunrise == null ? undefined : `Sunrise ${localTime(today.sunrise, forecast.timezone)}` },
  ] : [];

  return (
    <>
      <section className="wx-conditions" data-sky={current ? sky.sky : "neutral"} aria-labelledby="wx-current-heading">
        <div className="wx-current-place">
          <div><h2 id="wx-current-heading">{place.name}</h2>{place.region && <p>{place.region}</p>}</div>
          {current && <Icon name={sky.icon} />}
        </div>
        {current ? <div className="wx-current-reading">
          <strong>{rounded(current.temperature_2m, "°")}</strong>
          <div><p>{sky.label}</p><span>H {rounded(today?.temperature_2m_max, "°")} · L {rounded(today?.temperature_2m_min, "°")}</span></div>
        </div> : <p className="wx-point-status" role="status">
          {forecastError ? <>Forecast unavailable. <button type="button" onClick={retryForecast}>Retry</button></> : "Loading local forecast…"}
        </p>}
        {forecast && <p className="wx-conditions-time">Model estimate at {localTime(forecast.time, forecast.timezone)} local time</p>}
      </section>
      {forecast && <DailyForecast days={forecast.days} timezone={forecast.timezone} />}
      <section className="wx-details" aria-labelledby="wx-details-heading">
        <h2 id="wx-details-heading">Conditions & details</h2>
        <div className="wx-air-reading">
          <div><Icon name="air" /><strong>Air quality</strong><span>US AQI</span></div>
          {aqi !== null ? <p><i style={{ backgroundColor: `rgb(${fieldColor("air", aqi).join(",")})` }} />
            <strong>{Math.round(aqi)}</strong><span>{airCategory(Math.round(aqi))}</span></p>
            : <p role="status">{airError ? <>Air quality unavailable. <button type="button" onClick={retryAir}>Retry</button></> : "Loading air quality…"}</p>}
        </div>
        {details.length > 0 && <dl>{details.map(({ title, value, sub }) => <div key={title}>
          <dt>{title}</dt><dd>{value}{sub && <small>{sub}</small>}</dd>
        </div>)}</dl>}
      </section>
    </>
  );
}
