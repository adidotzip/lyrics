import React from "react";
import { createRoot } from "react-dom/client";
import "@uimaxbai/am-lyrics/am-lyrics.js";
import "./styles.css";
import { applyPerformanceMode } from "@/lib/performance";
import App from "./App.jsx";

applyPerformanceMode();

createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);