import React from "react";
import ReactDOM from "react-dom/client";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import App from "./App";
import "./styles.css";

// Route remote https requests (LLM APIs) through Tauri's HTTP client to bypass webview CORS.
const nativeFetch = window.fetch.bind(window);
window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  if (url.startsWith("https://")) {
    return tauriFetch(url, init as any);
  }
  return nativeFetch(input, init);
}) as typeof fetch;

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
