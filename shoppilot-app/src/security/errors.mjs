// Error type the server maps to { error: message, code } with the HTTP status.
export class SecError extends Error {
  constructor(status, code, message) {
    super(message ?? code);
    this.name = "SecError";
    this.status = status;
    this.code = code;
  }
}
