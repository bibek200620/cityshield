import type { IconName } from "../components/Icon";

type Condition = {
  label: string;
  sky: "clear" | "night" | "clouds" | "rain" | "snow" | "neutral";
  icon: IconName;
};

export function condition(code?: number | null, isDay?: number | null): Condition {
  if (code === 0 || code === 1) {
    if (isDay === 0) return { label: code === 0 ? "Clear night" : "Mainly clear", sky: "night", icon: "moon" };
    return { label: code === 0 ? "Clear sky" : "Mainly clear", sky: "clear", icon: "heat" };
  }
  if (code === 2) return { label: "Partly cloudy", sky: "clouds", icon: "partly" };
  if (code === 3) return { label: "Overcast", sky: "clouds", icon: "cloud" };
  if (code === 45 || code === 48) return { label: "Fog", sky: "clouds", icon: "cloud" };
  if (code === 71 || code === 73 || code === 75 || code === 77 || code === 85 || code === 86) {
    return { label: "Snow", sky: "snow", icon: "snow" };
  }
  if (code === 95 || code === 96 || code === 97 || code === 99) {
    return { label: "Thunderstorms", sky: "rain", icon: "rain" };
  }
  if (code === 51 || code === 53 || code === 55 || code === 56 || code === 57) {
    return { label: "Drizzle", sky: "rain", icon: "rain" };
  }
  if (code === 61 || code === 63 || code === 65 || code === 66 || code === 67 || code === 80 || code === 81 || code === 82) {
    return { label: "Rain", sky: "rain", icon: "rain" };
  }
  return { label: "Condition unavailable", sky: "neutral", icon: "thermometer" };
}
