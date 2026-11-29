import { expect, test, type Page, type Route } from "@playwright/test";

const HOUR = 3600;
const NOW = new Date("2026-11-28T11:30:00Z");
const MODEL_HOUR = Math.floor(NOW.valueOf() / (HOUR * 1000)) * HOUR;
const HOURS = Array.from({ length: 18 }, (_, index) => MODEL_HOUR + (index - 4) * HOUR);

function respond(route: Route, json: unknown, status = 200) {
  return route.fulfill({ status, json, headers: { "access-control-allow-origin": "*" } });
}

async function mockWeather(page: Page) {
  let failAirGrid = false;
  const forecastBatchSizes: number[] = [];
  await page.clock.setFixedTime(NOW);
  await page.route("https://basemaps.cartocdn.com/**", (route) => respond(route, {
    version: 8, sources: {}, layers: [{ id: "background", type: "background", paint: { "background-color": "#172334" } }],
  }));
  await page.route("https://api.open-meteo.com/v1/forecast?**", (route) => {
    const params = new URL(route.request().url()).searchParams;
    const latitudes = params.get("latitude")?.split(",") ?? [];
    if (params.has("hourly")) {
      forecastBatchSizes.push(latitudes.length);
      return respond(route, latitudes.map(() => ({
        hourly_units: { time: "unixtime", temperature_2m: "°C", precipitation: "mm", wind_speed_10m: "km/h", wind_direction_10m: "°" },
        hourly: { time: HOURS, temperature_2m: HOURS.map(() => 36), precipitation: HOURS.map((_, i) => i),
          wind_speed_10m: HOURS.map((_, i) => 10 + i), wind_direction_10m: HOURS.map(() => 210) },
      })));
    }
    const days = Array.from({ length: 10 }, (_, index) => MODEL_HOUR + index * 24 * HOUR);
    return respond(route, {
      timezone: "Asia/Kolkata", current: { time: MODEL_HOUR, temperature_2m: 28, weather_code: 2, is_day: 1 },
      daily: { time: days, temperature_2m_min: days.map(() => 19), temperature_2m_max: days.map(() => 29),
        weather_code: days.map(() => 2), precipitation_probability_max: days.map(() => 20) },
    });
  });
  await page.route("https://air-quality-api.open-meteo.com/v1/air-quality?**", (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.has("current")) return respond(route, { current: { us_aqi: 62 } });
    if (failAirGrid) return respond(route, { error: true }, 503);
    return respond(route, params.get("latitude")?.split(",").map(() => ({
      hourly_units: { time: "unixtime", us_aqi: "USAQI" }, hourly: { time: [MODEL_HOUR], us_aqi: [155] },
    })));
  });
  await page.route("https://geocoding-api.open-meteo.com/v1/search?**", (route) => respond(route, {
    results: [{ name: "Pune", admin1: "Maharashtra", country: "India", latitude: 18.52, longitude: 73.8567 }],
  }));
  return { forecastBatchSizes, failAir: (fail: boolean) => { failAirGrid = fail; } };
}

async function mapColors(page: Page) {
  const screenshot = await page.getByLabel("Interactive weather map").screenshot();
  return page.evaluate(async (image) => {
    const input = new Image();
    input.src = `data:image/png;base64,${image}`;
    await input.decode();
    const canvas = document.createElement("canvas");
    canvas.width = input.width;
    canvas.height = input.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Screenshot pixels unavailable");
    ctx.drawImage(input, 0, 0);
    const pixels = ctx.getImageData(50, 50, input.width - 100, input.height - 100).data;
    let warm = 0, green = 0, blue = 0, red = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      const [r, g, b] = [pixels[index], pixels[index + 1], pixels[index + 2]];
      if (r > 100 && r > g + 18 && r > b + 30) warm++;
      if (g > 110 && g > b + 25 && g > r + 25) green++;
      if (b > 100 && b > r + 45 && b > g + 15) blue++;
      if (r > 110 && r > g + 40 && b > g + 8) red++;
    }
    return { warm, green, blue, red };
  }, screenshot.toString("base64"));
}

test("weather modes draw distinct overlays and forecast playback changes the displayed data", async ({ page }) => {
  const { failAir, forecastBatchSizes } = await mockWeather(page);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/weather");
  await expect(page.getByRole("heading", { name: "Weather", exact: true })).toBeVisible();
  const map = page.getByRole("region", { name: "Weather layers and forecast map" });
  const marker = map.getByLabel("Map marker");
  const temperature = page.getByRole("radio", { name: "Temperature" });
  await expect(temperature).toBeChecked();
  await expect(marker).toHaveText("36°C");
  await expect.poll(async () => (await mapColors(page)).warm).toBeGreaterThan(10_000);
  await page.getByLabel("Interactive weather map").press("ArrowRight");
  await expect.poll(() => forecastBatchSizes.length).toBeGreaterThan(1);
  expect(forecastBatchSizes[1]).toBeLessThan(forecastBatchSizes[0]);
  await expect(marker).toHaveText("36°C");

  await temperature.press("ArrowLeft");
  await expect(page.getByRole("radio", { name: "Precipitation" })).toBeChecked();
  const timeline = page.getByRole("slider", { name: "Forecast hour" });
  await expect(timeline).toHaveValue("0");
  await expect(marker).toHaveText("5.0 mm/h");
  await expect.poll(async () => (await mapColors(page)).green).toBeGreaterThan(10_000);
  await timeline.press("ArrowRight");
  await expect(timeline).toHaveValue("1");
  await expect(marker).toHaveText("6.0 mm/h");
  await page.getByRole("button", { name: "Play forecast" }).click();
  await expect(timeline).not.toHaveValue("1");
  await page.getByRole("button", { name: "Pause forecast" }).click();
  await page.getByRole("button", { name: "1h", exact: true }).click();
  await expect(timeline).toHaveAttribute("max", "1");

  failAir(true);
  await temperature.press("ArrowRight");
  await expect(page.getByRole("radio", { name: "Air Quality" })).toBeChecked();
  await expect(map.getByText("Weather layer unavailable.")).toBeVisible();
  await expect(timeline).toHaveCount(0);
  failAir(false);
  await page.getByRole("button", { name: "Retry layer" }).click();
  await expect(marker).toHaveText("155 AQI");
  await expect.poll(async () => (await mapColors(page)).red).toBeGreaterThan(10_000);

  await page.getByRole("radio", { name: "Air Quality" }).press("ArrowRight");
  await expect(page.getByRole("radio", { name: "Wind" })).toBeChecked();
  await expect(timeline).toBeVisible();
  await expect(marker).toHaveText("15 km/h");
  await expect.poll(async () => (await mapColors(page)).blue).toBeGreaterThan(10_000);
  await expect(page.getByRole("button", { name: "Pause wind motion" })).toBeHidden();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.getByRole("button", { name: "Pause wind motion" }).click();
  await expect(page.getByRole("button", { name: "Animate wind" })).toBeVisible();
  await page.getByRole("link", { name: "Atlas" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { name: "India-wide weather map" })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Weather", exact: true })).toBeVisible();
  await expect(marker).toHaveText("36°C");
  expect(errors).toEqual([]);
});

test("weather supports mobile city search, saved locations, and device location", async ({ page, context }) => {
  await mockWeather(page);
  await page.setViewportSize({ width: 320, height: 720 });
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 19.076, longitude: 72.8777 });
  await page.goto("/weather");
  await expect(page.getByRole("heading", { name: "Bengaluru" })).toBeVisible();
  const search = page.getByRole("searchbox", { name: "Search for a city" });
  await search.fill("Pune");
  await expect(page.getByRole("button", { name: "Pune Maharashtra, India" })).toBeVisible();
  await search.press("Enter");
  await expect(page.getByRole("heading", { name: "Pune" })).toBeVisible();
  await expect(page.getByRole("region", { name: "10-day forecast" }).getByRole("listitem")).toHaveCount(10);
  await page.getByRole("button", { name: "Save location" }).click();
  await page.reload();
  await page.getByRole("button", { name: "Pune", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Pune" })).toBeVisible();
  await page.getByRole("button", { name: "Use my location" }).click();
  await expect(page.getByRole("heading", { name: "Current location" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});
