import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";
import "./workbench.css";

declare global {
	interface Window {
		codeMoniker: import("../shared/protocol").DesktopApi;
	}
}

const rootEl = document.getElementById("root");
if (rootEl) {
	createRoot(rootEl).render(<App />);
}
