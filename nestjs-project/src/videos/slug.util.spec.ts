import { generateVideoSlug, VIDEO_SLUG_LENGTH } from './slug.util';

describe('generateVideoSlug', () => {
  it('should return 11 base62 characters', () => {
    for (let i = 0; i < 1000; i++) {
      expect(generateVideoSlug()).toMatch(/^[0-9A-Za-z]{11}$/);
    }
    expect(VIDEO_SLUG_LENGTH).toBe(11);
  });

  it('should produce distinct values across successive calls', () => {
    const slugs = new Set(
      Array.from({ length: 1000 }, () => generateVideoSlug()),
    );

    expect(slugs.size).toBe(1000);
  });

  it('should use the whole alphabet (not only digits or one letter case)', () => {
    const joined = Array.from({ length: 200 }, () => generateVideoSlug()).join(
      '',
    );

    expect(joined).toMatch(/[0-9]/);
    expect(joined).toMatch(/[A-Z]/);
    expect(joined).toMatch(/[a-z]/);
  });
});
