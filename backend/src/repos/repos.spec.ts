import { describe, expect, it } from 'vitest';
import { chunkCode } from './chunk-code.js';
import { parseRepoUrl } from './github.js';

describe('parseRepoUrl', () => {
  it('parses common URL shapes', () => {
    expect(parseRepoUrl('https://github.com/vercel/next.js')).toEqual({ owner: 'vercel', name: 'next.js' });
    expect(parseRepoUrl('https://github.com/owner/repo.git')).toEqual({ owner: 'owner', name: 'repo' });
    expect(parseRepoUrl('https://github.com/owner/repo/tree/main/src')).toEqual({ owner: 'owner', name: 'repo' });
    expect(parseRepoUrl('github.com/owner/repo')).toEqual({ owner: 'owner', name: 'repo' });
    expect(parseRepoUrl('owner/repo')).toEqual({ owner: 'owner', name: 'repo' });
  });

  it('rejects anything that is not a GitHub repo', () => {
    expect(() => parseRepoUrl('https://gitlab.com/a/b')).toThrow();
    expect(() => parseRepoUrl('not a url')).toThrow();
  });
});

describe('chunkCode', () => {
  const text = Array.from({ length: 200 }, (_, i) => `line ${i + 1}`).join('\n');

  it('keeps accurate 1-based line numbers and covers the whole file', () => {
    const chunks = chunkCode(text);
    expect(chunks[0].start).toBe(1);
    expect(chunks[chunks.length - 1].end).toBe(200);

    const covered = new Set<number>();
    for (const c of chunks) for (let n = c.start; n <= c.end; n++) covered.add(n);
    expect(covered.size).toBe(200);
  });

  it('keeps every chunk within the size limit', () => {
    expect(chunkCode(text).every((c) => c.content.length <= 1400)).toBe(true);
    expect(chunkCode('x'.repeat(5000)).every((c) => c.content.length <= 1400)).toBe(true);
  });

  it('returns nothing for empty input', () => {
    expect(chunkCode('  \n\n ')).toEqual([]);
  });
});
