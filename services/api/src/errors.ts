/**
 * An error whose message is safe to show to the person who requested the deployment.
 * Anything that is NOT a UserError is logged on the server and replaced with a generic message,
 * so file paths and internals never leak through the API.
 */
export class UserError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UserError";
  }
}
