/** The storage refused to complete a multipart upload (missing parts, wrong ETags, unknown upload id). */
export class MultipartUploadRejectedError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'MultipartUploadRejectedError';
  }
}
