// demo.html inside the extension (opened from the popup's "Try the demo"). Asks the server it was
// built for for public market weather; falls back to the bundled snapshot.
import { createRoot } from "react-dom/client";
import { APP_NAME } from "@tilt/core/name";
import { SERVER_URL } from "@tilt/core/config";
import { DemoApp } from "../../ui/demo/DemoApp";
import "../../ui/demo/demo.css";

document.title = `${APP_NAME} demo`;
createRoot(document.getElementById("root")!).render(<DemoApp weatherUrl={`${SERVER_URL}/v1/weather`} coachUrl={`${SERVER_URL}/demo-api/coach`} />);
