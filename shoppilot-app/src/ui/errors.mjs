// Errors the sim throws on purpose. server.mjs turns them into { error } with this status.
export class SimError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "SimError";
    this.status = status;
  }
}
