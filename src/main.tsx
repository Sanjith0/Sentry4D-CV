import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./app/App";
import { phoneDemo, wantsPhoneSite } from "./lib/device";

/**
 * Phones get the touch viewer (?desktop forces the dashboard, ?ar forces the phone viewer). Its DEMO is played
 * by the dashboard app, full screen (see phoneDemo).
 */
const isPhone = wantsPhoneSite() && !phoneDemo();
const ARApp = lazy(() => import("./ar/ARApp"));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {isPhone ? (
      <Suspense fallback={null}>
        <ARApp />
      </Suspense>
    ) : (
      <App />
    )}
  </StrictMode>,
);
