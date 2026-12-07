/** Everything the unit tells of as it happens, but the pictures of every second (advanced mode). */
import { OutdoorsClient } from "pdigger-outdoors-sdk";

const unit = new OutdoorsClient();
for await (const message of unit.live({ kinds: ["visit", "event", "alignment", "stream"] })) {
  console.log(message.describe());
}
