import { randomInt } from 'node:crypto';

const SLUG_ALPHABET =
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
export const VIDEO_SLUG_LENGTH = 11;

/** Random, non-sequential base62 identifier used in the video's unique URL. */
export function generateVideoSlug(): string {
  let slug = '';
  for (let i = 0; i < VIDEO_SLUG_LENGTH; i++) {
    slug += SLUG_ALPHABET[randomInt(SLUG_ALPHABET.length)];
  }
  return slug;
}
