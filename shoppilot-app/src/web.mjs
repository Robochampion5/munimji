// Local pending-approvals page. Read-only listing (approve/deny stay in the CLI) so a stray browser tab can't move money.
import { createServer } from "node:http";

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

export function renderInbox(items) {
  const rows = items.map((i) => `<tr><td>${esc(i.id)}</td><td>${esc(i.kind)}</td><td>${esc(i.summary)}<br><small>${esc(i.payload?.text ?? "")}</small></td><td><code>shoppilot approve ${esc(i.id)}</code></td></tr>`).join("");
  return `<!doctype html><meta charset="utf-8"><title>ShopPilot inbox</title>
<style>body{font:16px system-ui;max-width:56rem;margin:2rem auto;padding:0 1rem}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:.5rem;text-align:left;vertical-align:top}small{color:#555}</style>
<h1>Pending approvals (${items.length})</h1>
${items.length ? `<table><tr><th>ID</th><th>Kind</th><th>What</th><th>Decide in terminal</th></tr>${rows}</table>` : "<p>Nothing waiting.</p>"}`;
}

// Scoped to one shop: a page for shop A never lists shop B's items.
export function createInboxServer(app, { shopId } = {}) {
  if (!shopId) throw new Error("createInboxServer needs { shopId }");
  return createServer((req, res) => {
    const port = req.socket.localPort;
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host)) { res.writeHead(403).end(); return; } // blocks DNS rebinding
    if (req.method !== "GET" || req.url !== "/") { res.writeHead(404).end(); return; }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(renderInbox(app.inbox.list("pending").filter((i) => app.shopOfItem(i) === shopId)));
  });
}
