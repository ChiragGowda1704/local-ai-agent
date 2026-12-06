export interface CodeChunk {
  start: number; // 1-based first line
  end: number; // 1-based last line
  content: string;
}

// Splits source code into chunks of up to ~60 lines / 1400 chars, preferring to end at blank lines,
// with a small overlap so a function that straddles a boundary still appears whole somewhere.
export function chunkCode(text: string, maxChars = 1400, maxLines = 60, overlapLines = 8): CodeChunk[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const chunks: CodeChunk[] = [];
  let i = 0;

  while (i < lines.length) {
    let j = i;
    let chars = 0;
    while (j < lines.length && j - i < maxLines && chars + lines[j].length + 1 <= maxChars) {
      chars += lines[j].length + 1;
      j++;
    }
    if (j === i) j = i + 1; // one huge line (minified code): take it alone

    // End on a blank line when there is one in the second half of the chunk
    if (j < lines.length) {
      for (let k = j; k > i + Math.floor((j - i) / 2); k--) {
        if (lines[k - 1].trim() === '') {
          j = k;
          break;
        }
      }
    }

    const content = lines.slice(i, j).join('\n');
    if (content.trim()) chunks.push({ start: i + 1, end: j, content: content.slice(0, maxChars) });

    if (j >= lines.length) break;
    i = Math.max(j - overlapLines, i + 1);
  }
  return chunks;
}
