/** The stored file is not a readable video (no video stream / unparseable). Not worth retrying. */
export class NotAVideoError extends Error {
  constructor(message = 'The uploaded file is not a readable video') {
    super(message);
    this.name = 'NotAVideoError';
  }
}
