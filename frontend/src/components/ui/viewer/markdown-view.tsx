import { Markdown } from '../markdown';
import { ZoomText } from './zoom-text';

/** A Markdown file drawn as the console draws any Markdown, zoomable. */
export function MarkdownView({ source }: { source: string }) {
  return (
    <ZoomText label="Markdown">
      <article className="w-full max-w-3xl p-6">
        <Markdown source={source} />
      </article>
    </ZoomText>
  );
}
