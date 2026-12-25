/**
 * Who a push goes to could not be read, so nobody got it. Thrown before anything is sent, never after: whoever catches
 * it may leave the send unmarked and try again without reaching anybody twice.
 *
 * In its own file, so that a test that stands in for lib/push still has it.
 */
export class PeopleNotRead extends Error {
  constructor(what: string, cause?: unknown) {
    super(`${what} not read: nobody was sent to`);
    this.name = 'PeopleNotRead';
    this.cause = cause;
  }
}

export const isPeopleNotRead = (err: unknown): err is PeopleNotRead => err instanceof PeopleNotRead;
