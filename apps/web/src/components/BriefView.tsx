import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

/** Problem brief (candidate-facing markdown from `GET /api/problems/:id`). Raw HTML is not rendered. */
export function BriefView({ brief, error }: { brief: string | undefined; error?: string }) {
  if (error) return <p className="p-4 text-sm text-red-400">Could not load the brief: {error}</p>;
  if (brief === undefined) return <p className="p-4 text-sm text-ide-muted">Loading brief…</p>;
  return (
    <article className="markdown max-w-3xl px-5 py-3 text-sm leading-relaxed" data-testid="brief">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer" />,
        }}
      >
        {brief}
      </ReactMarkdown>
    </article>
  );
}
