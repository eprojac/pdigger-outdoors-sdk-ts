/** What to do when something goes wrong. */
import { ErrorCode, Yard, isOutdoorsError } from "pdigger-outdoors-sdk";

const yard = new Yard();
try {
  console.log((await yard.now()).describe());
} catch (error) {
  if (!isOutdoorsError(error)) throw error;
  if (error.code === ErrorCode.WhichPlace) {
    const places = await yard.places();
    console.log("several places:", places.map((place) => place.id).join(", "));
  } else if (error.code === ErrorCode.Transport || error.code === ErrorCode.NotReady) {
    console.log("the unit does not answer; try again later");
  } else {
    throw error;
  }
}
