import React, { lazy, Suspense } from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import "maplibre-gl/dist/maplibre-gl.css";
import "./index.css";
import "./weather.css";

const Atlas = lazy(() => import("./App"));
const LandingPage = lazy(() => import("./landing/LandingPage"));
const WeatherPage = lazy(() => import("./weather/WeatherPage"));

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <BrowserRouter>
      <Suspense>
        <Routes>
          <Route path="/" element={<Atlas />} />
          <Route path="/welcome" element={<LandingPage />} />
          <Route path="/weather" element={<WeatherPage />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  </React.StrictMode>,
);
