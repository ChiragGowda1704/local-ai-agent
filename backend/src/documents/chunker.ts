// Splits text into chunks of ~maxChars, keeping paragraphs together where possible.
export function chunkText(text: string, maxChars = 800, overlap = 120): string[] {
  const paragraphs = text
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  let current = '';

  const flush = () => {
    if (current.trim()) chunks.push(current.trim());
    current = '';
  };

  for (const p of paragraphs) {
    // A single huge paragraph: slice it with overlap so context isn't cut mid-thought
    if (p.length > maxChars) {
      flush();
      for (let i = 0; i < p.length; i += maxChars - overlap) {
        chunks.push(p.slice(i, i + maxChars));
        if (i + maxChars >= p.length) break;
      }
      continue;
    }
    if ((current + '\n\n' + p).length > maxChars) flush();
    current = current ? current + '\n\n' + p : p;
  }
  flush();
  return chunks;
}
