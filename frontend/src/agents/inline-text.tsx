import { type ReactNode, useRef } from 'react';
import { useBrowserPanel, useOpensInPanel } from '../browser/browser-links';
import { isWebUrl } from '../browser/loopback';
import { PullRequestLinkPreview } from '../workspace/pr-link-preview';
import { useLinkMenu } from './reply-links';

const PIECES = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\([^)\s]+\)|https?:\/\/[^\s<>`]+)/;
const MARKDOWN_LINK = /^\[([^\]]+)\]\(([^)\s]+)\)$/;
/** Punctuation that ends a sentence, not a bare address. */
const TRAILING = /[.,;:!?)\]'"]+$/;

/**
 * A link in agent text. A link opens in the Session's Browser panel when the Session has one and Settings › Browser's "Open links in" takes
 * it (by default, a page on this machine); any other link,
 * and a click with Cmd, Ctrl, Shift or Alt, opens a new tab of the operator's own browser. A right click offers both,
 * and copying it. A pull request of an imported Repo shows its card on hover.
 */
export function TextLink({ href, children }: { href: string; children: ReactNode }) {
  const panel = useBrowserPanel();
  const inPanel = useOpensInPanel();
  const link = useRef<HTMLAnchorElement>(null);
  const menu = useLinkMenu(href, () => link.current?.textContent ?? '');
  return (
    <PullRequestLinkPreview href={href}>
      <a
        ref={link}
        href={href}
        onContextMenu={menu.onContextMenu}
        onKeyDown={menu.onKeyDown}
        target="_blank"
        rel="noopener noreferrer"
        className="text-info underline break-all"
        onClick={(event) => {
          if (!panel || !inPanel(href)) return;
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          panel.open(href);
        }}
      >
        {children}
      </a>
    </PullRequestLinkPreview>
  );
}

/**
 * Agent text with its inline Markdown drawn: `**bold**`, `` `code` `` and links, `[text](url)` or a bare `http(s)://`
 * address. Anything else shows as written.
 */
export function InlineText({ text, codeClassName = '' }: { text: string; codeClassName?: string }) {
  return text.split(PIECES).map((piece, index) => {
    if (piece.startsWith('**') && piece.endsWith('**') && piece.length > 4) {
      // biome-ignore lint/suspicious/noArrayIndexKey: pieces sit by position and never reorder
      return <strong key={index}>{piece.slice(2, -2)}</strong>;
    }
    if (piece.startsWith('`') && piece.endsWith('`') && piece.length > 2) {
      return (
        // biome-ignore lint/suspicious/noArrayIndexKey: pieces sit by position and never reorder
        <code key={index} className={`font-mono ${codeClassName}`}>
          {piece.slice(1, -1)}
        </code>
      );
    }
    const link = MARKDOWN_LINK.exec(piece);
    if (link?.[1] && link[2] && isWebUrl(link[2])) {
      return (
        // biome-ignore lint/suspicious/noArrayIndexKey: pieces sit by position and never reorder
        <TextLink key={index} href={link[2]}>
          {link[1]}
        </TextLink>
      );
    }
    if (/^https?:\/\//.test(piece)) {
      const address = piece.replace(TRAILING, '');
      if (isWebUrl(address)) {
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: pieces sit by position and never reorder
          <span key={index}>
            <TextLink href={address}>{address}</TextLink>
            {piece.slice(address.length)}
          </span>
        );
      }
    }
    return piece;
  });
}
