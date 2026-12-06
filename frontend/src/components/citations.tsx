import type { Components } from 'react-markdown';

// Matches inline code like src/auth/auth.service.ts:42-80 (path:line or path:start-end)
const CITE = /^([\w@./+-]+\.\w+):(\d+)(?:[-–](\d+))?$/;

// Turns citations in the answer into clickable chips that open the exact lines on GitHub
export function citeComponents(repoUrl?: string): Components {
  return {
    code({ children, className }) {
      const text = String(children).replace(/\n$/, '').trim();
      const m = !className && repoUrl ? CITE.exec(text) : null;

      if (m) {
        const [, path, from, to] = m;
        const href = `${repoUrl!.replace(/\.git$/, '')}/blob/HEAD/${path}#L${from}${to ? `-L${to}` : ''}`;
        return (
          <a className="cite" href={href} target="_blank" rel="noreferrer" title={`Open ${path} on GitHub`}>
            <span>📄</span>
            {path.split('/').pop()}
            <em>
              :{from}
              {to ? `–${to}` : ''}
            </em>
          </a>
        );
      }
      return <code className={className}>{children}</code>;
    },
  };
}
