// Outbound channels share one shape: { platform, send(chatId, text) -> { success } }.
import { join } from "node:path";
import { jsonl } from "./store.mjs";

// Offline channel: "sends" by appending to outbox.jsonl, so demos and tests can read what went out.
export function createMockChannel(dir, platform = "mock") {
  const outbox = jsonl(join(dir, "outbox.jsonl"));
  return {
    platform,
    send: async (chatId, text) => { outbox.append({ to: chatId, text }); return { success: true }; },
    sent: () => outbox.all(),
    // Erasure: drop every logged message sent to this chat id.
    forget: (chatId) => outbox.rewrite((r) => r.to !== chatId)
  };
}
