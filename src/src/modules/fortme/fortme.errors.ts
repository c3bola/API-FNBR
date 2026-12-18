export class FortmeError extends Error {
  constructor(
    public readonly statusCode: 400 | 404 | 409 | 422 | 501 | 502,
    message: string,
  ) {
    super(message);
  }
}
