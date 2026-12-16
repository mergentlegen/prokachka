// The database did not answer, or answered with an error. This is not the same as «no such user»: a participant who is
// signed in must not be sent to the sign-in screen because the database was unreachable for a minute.
export const SERVICE_UNAVAILABLE_MESSAGE = "Сервер временно не может получить данные. Попробуйте ещё раз через минуту.";

export class ServiceUnavailableError extends Error {
  readonly status = 503;
  constructor(message = SERVICE_UNAVAILABLE_MESSAGE) {
    super(message);
    this.name = "ServiceUnavailableError";
  }
}
