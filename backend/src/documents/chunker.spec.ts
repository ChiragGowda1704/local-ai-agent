import { describe, expect, it } from 'vitest';
import { chunkText } from './chunker.js';

describe('chunkText', () => {
  it('returns no chunks for empty text', () => {
    expect(chunkText('   \n\n  ')).toEqual([]);
  });

  it('keeps short text as a single chunk', () => {
    expect(chunkText('Hello world')).toEqual(['Hello world']);
  });

  it('splits many paragraphs into chunks of at most 800 characters', () => {
    const text = Array.from({ length: 30 }, (_, i) => `Paragraph ${i} `.padEnd(100, 'x')).join('\n\n');
    const chunks = chunkText(text);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.length <= 800)).toBe(true);
  });

  it('slices one huge paragraph into overlapping chunks', () => {
    const chunks = chunkText('a'.repeat(2000));
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.length <= 800)).toBe(true);
  });
});
