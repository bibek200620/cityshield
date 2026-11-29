import { useEffect, useState } from "react";

type Request<T> = { key: string; attempt: number } & (
  | { status: "ready"; data: T }
  | { status: "error" }
);

export function useWeatherResource<T>(key: string | null, load: (signal: AbortSignal) => Promise<T>, delay = 0) {
  const [result, setResult] = useState<Request<T> | null>(null);
  const [attempt, setAttempt] = useState(0);
  const current = result?.key === key && result.attempt === attempt ? result : null;

  useEffect(() => {
    if (key === null) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void load(controller.signal).then((data) => {
        if (!controller.signal.aborted) setResult({ key, attempt, status: "ready", data });
      }).catch(() => {
        if (!controller.signal.aborted) setResult({ key, attempt, status: "error" });
      });
    }, delay);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [key, load, attempt, delay]);

  return {
    data: current?.status === "ready" ? current.data : null,
    error: current?.status === "error",
    loading: key !== null && current === null,
    retry: () => setAttempt((value) => value + 1),
  };
}
