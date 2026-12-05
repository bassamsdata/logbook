import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/fonts.css";
import "./styles/tokens.css";
import "./styles/primitives.css";
import "./styles/code.css";
import "./styles/chat.css";
import "./styles/app.css";
import { App } from "./App.tsx";
import { applyToDocument } from "./lib/settings.ts";

applyToDocument();

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
