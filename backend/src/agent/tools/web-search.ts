import { Tool } from './tool.types.js';

const MAX_RESULTS = 5;
const SNIPPET_CHARS = 600;

type Hit = { title: string; url: string; snippet: string };

// Best option: Tavily (a search API built for AI agents)
async function tavily(query: string, key: string): Promise<{ answer?: string; hits: Hit[] }> {
  const res = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      query,
      search_depth: 'basic',
      max_results: MAX_RESULTS,
      include_answer: true,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`Tavily returned ${res.status}${res.status === 401 ? ' (check TAVILY_API_KEY)' : ''}`);
  }
  const data = (await res.json()) as {
    answer?: string;
    results?: { title: string; url: string; content: string }[];
  };
  return {
    answer: data.answer,
    hits: (data.results ?? []).map((r) => ({
      title: r.title,
      url: r.url,
      snippet: (r.content ?? '').slice(0, SNIPPET_CHARS),
    })),
  };
}

// No-key fallback: Wikipedia
async function wikipedia(query: string): Promise<Hit[]> {
  const url = new URL('https://en.wikipedia.org/w/api.php');
  url.search = new URLSearchParams({
    action: 'query',
    generator: 'search',
    gsrsearch: query,
    gsrlimit: '4',
    prop: 'extracts',
    exintro: '1',
    explaintext: '1',
    exchars: String(SNIPPET_CHARS),
    format: 'json',
    formatversion: '2',
  }).toString();

  const res = await fetch(url, {
    headers: { 'User-Agent': 'Clank/1.0 (local AI assistant)' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Wikipedia returned ${res.status}`);

  const data = (await res.json()) as {
    query?: { pages?: { title: string; index?: number; extract?: string }[] };
  };
  return (data.query?.pages ?? [])
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    .filter((p) => p.extract)
    .map((p) => ({
      title: p.title,
      url: `https://en.wikipedia.org/wiki/${encodeURIComponent(p.title.replace(/ /g, '_'))}`,
      snippet: p.extract as string,
    }));
}

export const webSearchTool: Tool = {
  name: 'web_search',
  description:
    'Search the internet for current or recent information: news, sports results and winners, scores, prices, people, events, or anything that may have changed or that you are unsure about. Returns snippets with source URLs.',
  parameters: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: 'A short search query, e.g. "T20 World Cup winner"',
      },
    },
    required: ['query'],
  },
  execute: async (args) => {
    const query = String(args.query ?? '').trim();
    if (!query) throw new Error('query is required');

    const key = process.env.TAVILY_API_KEY?.trim();
    let answer: string | undefined;
    let hits: Hit[];
    let source: string;

    if (key) {
      ({ answer, hits } = await tavily(query, key));
      source = 'Tavily web search';
    } else {
      hits = await wikipedia(query);
      source = 'Wikipedia only, because no TAVILY_API_KEY is set';
    }

    if (!hits.length && !answer) return `No results found for "${query}".`;

    const lines = [`Search results for "${query}" (${source}). Today is ${new Date().toDateString()}.`];
    if (answer) lines.push(`Quick answer: ${answer}`);
    hits.forEach((h, i) => lines.push(`[${i + 1}] ${h.title}\n${h.url}\n${h.snippet}`));
    return lines.join('\n\n');
  },
};
