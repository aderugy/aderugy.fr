// Order matters: opening state, then the fake bridge, then the real window (or the site's phone trainer).
import "./seed";
import "./bridge";
if (new URLSearchParams(location.search).get("page") === "phone") void import("./phone");
else void import("../src/main");
