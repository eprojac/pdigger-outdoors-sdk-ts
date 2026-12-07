/**
 * Wait until a vehicle stands on the scale (advanced mode).
 *
 * `zones` are the zones its middle is in. Whether all of it is on the scale is told by its visit (`whole`).
 */
import { NowMessage, OutdoorsClient, type Message } from "pdigger-outdoors-sdk";

function onTheScale(message: Message): boolean {
  if (!(message instanceof NowMessage)) return false;
  return message.now.objects.some((o) => o.kind === "vehicle" && o.state === "standing" && o.zones.includes("scale"));
}

const unit = new OutdoorsClient();
const message = await unit.waitFor(onTheScale, { kinds: ["now"], timeoutMs: 3_600_000 });
console.log((message as NowMessage).now.describe());
unit.close();
