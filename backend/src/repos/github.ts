import { BadRequestException } from '@nestjs/common';
import { strFromU8, unzipSync } from 'fflate';

export interface RepoRef {
  owner: string;
  name: string;
}
export interface RepoFile {
  path: string;
  content: string;
}

const MAX_ZIP_BYTES = Number(process.env.MAX_REPO_ZIP_MB ?? 80) * 1024 * 1024;
const MAX_FILE_BYTES = 150_000;
const MAX_FILES = Number(process.env.MAX_REPO_FILES ?? 600);

const IGNORED_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', 'out', '.next', '.nuxt', '.cache', 'coverage', 'vendor',
  'target', '__pycache__', '.venv', 'venv', '.idea', '.vscode', '.gradle', 'pods', '.terraform',
  '.turbo', '.svelte-kit',
]);
const IGNORED_FILES = new Set([
  'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'cargo.lock', 'poetry.lock',
  'pipfile.lock', 'composer.lock', 'go.sum', '.ds_store',
]);
const CODE_EXT = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'java', 'kt', 'go', 'rs', 'rb', 'php', 'cs', 'cpp',
  'cc', 'c', 'h', 'hpp', 'swift', 'scala', 'sh', 'bash', 'sql', 'md', 'mdx', 'txt', 'json', 'yaml',
  'yml', 'toml', 'ini', 'cfg', 'html', 'css', 'scss', 'vue', 'svelte', 'gradle', 'dart', 'lua', 'r',
  'ex', 'exs', 'prisma', 'graphql', 'proto', 'tf',
]);
const SPECIAL_NAMES = new Set(['dockerfile', 'makefile']);

// Accepts https://github.com/owner/repo, .../repo.git, .../repo/tree/main/src, or owner/repo
export function parseRepoUrl(input: string): RepoRef {
  const s = input.trim();
  const m =
    /^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[/?#].*)?$/i.exec(s) ??
    /^([\w.-]+)\/([\w.-]+?)(?:\.git)?$/.exec(s);
  if (!m) throw new BadRequestException('Paste a GitHub repo URL like https://github.com/owner/repo');
  return { owner: m[1], name: m[2] };
}

export async function downloadRepoZip(ref: RepoRef): Promise<Uint8Array> {
  const token = process.env.GITHUB_TOKEN?.trim();
  const url = token
    ? `https://api.github.com/repos/${ref.owner}/${ref.name}/zipball`
    : `https://github.com/${ref.owner}/${ref.name}/archive/HEAD.zip`;
  const headers: Record<string, string> = { 'User-Agent': 'Clank' };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
    headers.Accept = 'application/vnd.github+json';
  }

  const res = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(120_000) });
  if (res.status === 404) {
    throw new Error('Repository not found. Is it public? (Set GITHUB_TOKEN to use private repos.)');
  }
  if (!res.ok) throw new Error(`GitHub returned ${res.status}`);

  const declared = Number(res.headers.get('content-length') ?? 0);
  if (declared > MAX_ZIP_BYTES) throw new Error(`Repository is too large (over ${Math.round(MAX_ZIP_BYTES / 1048576)} MB)`);
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.byteLength > MAX_ZIP_BYTES) throw new Error(`Repository is too large (over ${Math.round(MAX_ZIP_BYTES / 1048576)} MB)`);
  return buf;
}

function isCandidate(rel: string, size: number): boolean {
  const segments = rel.split('/');
  const lower = segments[segments.length - 1].toLowerCase();
  if (segments.slice(0, -1).some((s) => IGNORED_DIRS.has(s.toLowerCase()))) return false;
  if (IGNORED_FILES.has(lower) || lower.includes('.min.') || lower.endsWith('.map')) return false;
  if (size === 0 || size > MAX_FILE_BYTES) return false;
  const dot = lower.lastIndexOf('.');
  const ext = dot > 0 ? lower.slice(dot + 1) : '';
  return CODE_EXT.has(ext) || SPECIAL_NAMES.has(lower);
}

// Lower score = more important. Big repos get cut off, so the important files must come first.
function rank(path: string): number {
  const lower = path.toLowerCase();
  const depth = path.split('/').length - 1;
  let score = depth * 2;
  if (/^readme/.test(lower)) score -= 20;
  if (/^(src|lib|app|packages|server|backend|frontend|cmd|internal|pkg|core)\//.test(lower)) score -= 8;
  if (/(^|\/)(test|tests|__tests__|spec|docs?|examples?|fixtures?|e2e|mocks?|samples?)(\/|$)/.test(lower)) score += 12;
  if (/\.(md|mdx|txt)$/.test(lower) && !/^readme/.test(lower)) score += 6;
  if (/\.(json|ya?ml|toml)$/.test(lower) && depth > 0) score += 5;
  return score;
}

export function extractRepoFiles(zip: Uint8Array): { files: RepoFile[]; skipped: number } {
  // Pass 1: list candidates without decompressing anything
  const candidates: { name: string; rel: string }[] = [];
  unzipSync(zip, {
    filter: (f) => {
      if (f.name.endsWith('/')) return false;
      const rel = f.name.split('/').slice(1).join('/'); // drop the "repo-hash/" prefix
      if (rel && isCandidate(rel, f.originalSize)) candidates.push({ name: f.name, rel });
      return false;
    },
  });

  const ranked = candidates.sort((a, b) => rank(a.rel) - rank(b.rel));
  const kept = ranked.slice(0, MAX_FILES);
  const keptNames = new Set(kept.map((c) => c.name));

  // Pass 2: decompress only the files we keep
  const raw = unzipSync(zip, { filter: (f) => keptNames.has(f.name) });
  const files: RepoFile[] = [];
  for (const c of kept) {
    const data = raw[c.name];
    if (!data) continue;
    const content = strFromU8(data);
    if (content.includes('\u0000') || !content.trim()) continue; // binary or empty
    files.push({ path: c.rel, content });
  }
  return { files, skipped: Math.max(0, ranked.length - MAX_FILES) };
}
