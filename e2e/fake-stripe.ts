/** Runs the stand-in Stripe beside the second test server. */
import { FakeStripe } from "../tests/fakeStripe.ts";
const s = new FakeStripe();
s.hook = "http://127.0.0.1:4398/stripe";
await s.start(4397);
