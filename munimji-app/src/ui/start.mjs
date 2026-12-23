// `pnpm ui`: starts the local simulator on 127.0.0.1 only. Offline; no keys; sandbox money.
import { createSim } from "./sim.mjs";
import { startUi } from "./server.mjs";
import { futureAgiConfig, startTracing } from "../futureagi.mjs";
import { trajectDbConfig } from "../trajectdb.mjs";

startTracing(futureAgiConfig(), trajectDbConfig()); // before createSim, which reads whether tracing is on
const port = Number(process.env.MUNIMJI_UI_PORT ?? process.argv[2] ?? 4173);
const sim = createSim();
const { url } = await startUi({ sim, port });
sim.warmRunlog(); // compute the run log once in the background so the tab opens instantly
console.log(`Munimji Simulator (local chat simulator, sandbox money, not connected to WhatsApp): ${url}`);
console.log("Add ?present=1 for recording mode. Ctrl+C to stop.");
