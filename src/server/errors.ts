export class AppError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 422 | 429 | 502,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}
export const notFound = (what: string) => new AppError(404, `${what} not found`);
