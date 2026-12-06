// Thrown when the client cancels a request (e.g. presses Stop)
export class RequestAbortedError extends Error {
  constructor() {
    super('Request aborted by the client');
    this.name = 'RequestAbortedError';
  }
}
