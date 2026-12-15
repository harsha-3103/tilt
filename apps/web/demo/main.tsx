// The hosted demo (/demo on the server): the extension's demo page, no install needed. Same
// component, same checker; market weather from this server's public /v1/weather (same origin).
import { createRoot } from "react-dom/client";
import { APP_NAME } from "@tilt/core/name";
import { DemoApp } from "../../extension/ui/demo/DemoApp";
import "../../extension/ui/demo/demo.css";
import iconUrl from "../../extension/public/icon.svg?url";

document.title = `${APP_NAME} demo`;
// The tab icon: the same mark as the toolbar icon.
document.head.append(Object.assign(document.createElement("link"), { rel: "icon", type: "image/svg+xml", href: iconUrl }));
createRoot(document.getElementById("root")!).render(<DemoApp weatherUrl="/v1/weather" coachUrl="/demo-api/coach" />);
