import { expect, test } from "@playwright/test";

const start = { lat: 12.971, lng: 77.637 };
const destination = { lat: 12.926, lng: 77.677 };
const coordinates = [[start.lng, start.lat], [77.651, 12.957], [destination.lng, destination.lat]];
const headers = { "access-control-allow-origin": "*" };

test("starting GPS guidance enables the 3D navigation map and Stop returns to route preview", async ({ page, context }) => {
  const starts: unknown[] = [];
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: start.lat, longitude: start.lng });
  await page.emulateMedia({ reducedMotion: "reduce" });

  await page.route("https://basemaps.cartocdn.com/**", (route) => route.fulfill({ json: {
    version: 8, sources: {}, layers: [{ id: "background", type: "background", paint: { "background-color": "#edf3fa" } }],
  }, headers }));
  await page.route("**/api/places/search?*", (route) => {
    const query = new URL(route.request().url()).searchParams.get("query");
    const origin = query === "Indiranagar";
    return route.fulfill({ json: { status: "ready", results: [{
      ...(origin ? start : destination), id: origin ? "start" : "destination",
      name: origin ? "Indiranagar" : "Bellandur", category: "suburb",
    }] }, headers });
  });
  await page.route("**/api/drive/routes", (route) => {
    starts.push(route.request().postDataJSON().source);
    return route.fulfill({ json: {
      source: "Test route", shortest_available: true, runoff_available: false,
      traffic: { status: "unavailable" }, weather: { status: "unavailable" }, flood_reports: { status: "unavailable" },
      routes: [{ id: "0", labels: ["Best estimated time"], distance_km: 7, eta_seconds: 600, coordinates }],
    }, headers });
  });

  await page.goto("/");
  await page.getByRole("button", { name: "Routes", exact: true }).click();
  await page.getByRole("searchbox", { name: "Search source by place name" }).fill("Indiranagar");
  await page.getByRole("button", { name: "Indiranagar suburb" }).click();
  await page.getByRole("searchbox", { name: "Search destination by place name" }).fill("Bellandur");
  await page.getByRole("button", { name: "Bellandur suburb" }).click();
  await page.getByRole("button", { name: "Compare car routes" }).click();
  await expect(page.getByLabel("3D navigation map")).toHaveCount(0);

  await page.getByRole("button", { name: "Start navigation", exact: true }).click();
  const guidance = page.getByRole("region", { name: "Live GPS navigation" });
  await expect(guidance.getByText("Following live GPS")).toBeVisible();
  await expect(page.getByLabel("3D navigation map")).toBeVisible();
  await expect(page.getByRole("img", { name: "Your current GPS location" })).toBeVisible();
  expect(starts).toHaveLength(2);
  expect(starts[1]).toMatchObject(start);

  await guidance.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.getByLabel("3D navigation map")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Start navigation", exact: true })).toBeVisible();
});
