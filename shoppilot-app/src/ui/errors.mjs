// Errors the sim throws on purpose. server.mjs turns them into { error } with this status.
export class SimError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    Object.assign(this, extra); // e.g. retryAfterMs for a 429
    this.name = "SimError";
    this.status = status;
  }
}
