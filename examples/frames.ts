/**
 * What one camera sees, picture by picture: the last minute, then live (advanced mode).
 *
 *     node examples/frames.ts cam-a
 */
import { OutdoorsClient } from "pdigger-outdoors-sdk";

const [stream = "cam-a"] = process.argv.slice(2);
const unit = new OutdoorsClient();
for await (const frame of unit.streams.frames(stream, { since: "-1m", every: 1 })) {
  const seen = frame.objects.map((o) => `${o.id} ${o.label}`).join(", ");
  console.log(frame.time.toISOString().slice(11, 19), seen || "nothing");
}
