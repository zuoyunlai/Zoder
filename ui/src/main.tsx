import React from "react";
import ReactDOM from "react-dom/client";
import "./migrateStorage";
import App from "./App";
import "./styles.css";
import { applyPalette, loadPalette } from "./theme/palette";

applyPalette(loadPalette());

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
