// `pnpm ui`: starts the local simulator on 127.0.0.1 only. Offline; no keys; sandbox money.
import { createSim } from "./sim.mjs";
import { startUi } from "./server.mjs";

const port = Number(process.env.SHOPPILOT_UI_PORT ?? process.argv[2] ?? 4173);
const { url } = await startUi({ sim: createSim(), port });
console.log(`ShopPilot Simulator (local chat simulator, sandbox money, not connected to WhatsApp): ${url}`);
console.log("Add ?present=1 for recording mode. Ctrl+C to stop.");
