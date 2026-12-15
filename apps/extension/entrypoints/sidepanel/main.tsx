// Chrome's side panel: the same app as the popup, full height and roomier.
import { createRoot } from "react-dom/client";
import { Popup } from "../popup/Popup";
import "../popup/style.css";

createRoot(document.getElementById("root")!).render(<Popup place="sidepanel" />);
