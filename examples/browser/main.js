// Starts the viz example with what the page's address says: ?place=&at=&focus=a,b&area=x0,y0,x1,y1&stream=
// &camera=three|top&mode=advanced|simple&blur=<pixels>; without `at`: what is there now, and on.
import { areaOf, start } from "./app.js";

const q = new URLSearchParams(location.search);
const list = (name) => (q.get(name) ?? "").split(",").filter(Boolean);
start({
  place: q.get("place") ?? undefined,
  at: q.get("at") ?? undefined,
  focus: list("focus"),
  area: areaOf(q.get("area")),
  stream: q.get("stream") ?? undefined,
  camera: q.get("camera") === "top" ? "top" : "three",
  mode: q.get("mode") === "simple" ? "simple" : "advanced",
  blur: Number(q.get("blur") ?? "0"),
})
  .then(({ shown }) => {
    document.body.dataset.done = String(shown.count);
  })
  .catch((err) => {
    document.getElementById("status").textContent = `error: ${err}`;
    document.body.dataset.done = "error";
  });
