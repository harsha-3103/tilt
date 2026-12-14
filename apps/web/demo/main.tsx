// The hosted demo (/demo on the server): the extension's demo page, no install needed. Same
// component, same checker; market weather from this server's public /v1/weather (same origin).
import { createRoot } from "react-dom/client";
import { APP_NAME } from "@tilt/core/name";
import { DemoApp } from "../../extension/ui/demo/DemoApp";
import "../../extension/ui/demo/demo.css";

document.title = `${APP_NAME} demo`;
createRoot(document.getElementById("root")!).render(<DemoApp weatherUrl="/v1/weather" coachUrl="/demo-api/coach" />);
