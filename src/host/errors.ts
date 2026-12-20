/** Error carrying a machine-readable code for command receipts. */
export class CommandError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}
