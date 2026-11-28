export class NotReadyError extends Error {
  override name = 'NotReadyError';
  constructor(readonly state: string) {
    super(`module session is not ready (state: ${state})`);
  }
}

export class RequestTimeoutError extends Error {
  override name = 'RequestTimeoutError';
  constructor(
    readonly expected: string,
    readonly timeoutMs: number,
  ) {
    super(`no ${expected} response within ${timeoutMs} ms`);
  }
}

export class SessionClosedError extends Error {
  override name = 'SessionClosedError';
  constructor(readonly reason: string) {
    super(`session closed: ${reason}`);
  }
}

/** A command that CommandGate refused (unknown zone, mode not valid for the appliance, …). */
export class GateError extends Error {
  override name = 'GateError';
}
