import { useContext, useEffect, useState } from 'react';
import { apiBlob } from '../lib/api';
import { ImageGallery } from './image-gallery';
import { MessagePagesContext } from './timeline-context';

/**
 * An image the daemon serves only with the console's credential, read as bytes and shown from a blob address, so an
 * `<img>` needs no token in its address. Null until it loads; `failed` when it never will.
 */
function useBlobAddress(path: string | null): string | null | 'failed' {
  const [address, setAddress] = useState<string | null | 'failed'>(null);
  useEffect(() => {
    if (path === null) return;
    let url: string | null = null;
    let live = true;
    setAddress(null);
    apiBlob(path).then(
      (blob) => {
        if (!live) return;
        url = URL.createObjectURL(blob);
        setAddress(url);
      },
      () => live && setAddress('failed'),
    );
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [path]);
  return address;
}

const sessionPath = (sessionId: string) => `/sessions/${encodeURIComponent(sessionId)}`;

/** The address a reply's image in the Session's folder is read from. */
export const mediaAddress = (sessionId: string, file: string) =>
  `${sessionPath(sessionId)}/media?path=${encodeURIComponent(file)}`;

/** The address a tool result's kept image is read from. */
export const toolImageAddress = (sessionId: string, name: string) =>
  `${sessionPath(sessionId)}/tool-images/${encodeURIComponent(name)}`;

function Loaded({
  address,
  alt,
  className,
  onOpen,
}: {
  address: string | null | 'failed';
  alt: string;
  className: string;
  onOpen: (src: string) => void;
}) {
  if (address === 'failed')
    return <span className="text-xs text-neutral-600">[{alt || 'image'} could not be shown]</span>;
  if (address === null) return <span className={`inline-block animate-pulse rounded bg-neutral-200 ${className}`} />;
  return (
    <button
      type="button"
      title={`Open ${alt || 'the image'}`}
      onClick={() => onOpen(address)}
      className="inline-block cursor-zoom-in border-0 bg-transparent p-0"
    >
      <img src={address} alt={alt} className={className} />
    </button>
  );
}

/**
 * An image a reply names by a path in the Session's folder (`![home](shots/home.png)`), drawn inline; a click opens it
 * large. Outside a Session's conversation there is no folder to read from, so it stays as its alt text.
 */
export function ReplyImage({ src, alt }: { src: string; alt: string }) {
  const pages = useContext(MessagePagesContext);
  const address = useBlobAddress(pages ? mediaAddress(pages.sessionId, src) : null);
  const [open, setOpen] = useState<string | null>(null);
  if (pages === null) return <span>{alt}</span>;
  return (
    <>
      <Loaded
        address={address}
        alt={alt || src}
        className="inline h-auto max-h-96 max-w-full rounded-md align-middle"
        onOpen={setOpen}
      />
      {open && <ImageGallery images={[{ src: open, name: alt || src }]} index={0} onClose={() => setOpen(null)} />}
    </>
  );
}

/** One kept image of a tool result, as a thumbnail. */
function ToolImage({ address, name, onOpen }: { address: string; name: string; onOpen: (src: string) => void }) {
  const loaded = useBlobAddress(address);
  return (
    <Loaded
      address={loaded}
      alt={name}
      className="h-24 max-w-48 rounded-md border border-line object-contain"
      onOpen={onOpen}
    />
  );
}

/** The images a tool returned (a screenshot, a read PNG), as thumbnails under its output; a click opens one large. */
export function ToolImages({ sessionId, names }: { sessionId: string; names: readonly string[] }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div data-panel="images" className="flex flex-wrap gap-2">
      {names.map((name, at) => (
        <ToolImage
          key={name}
          address={toolImageAddress(sessionId, name)}
          name={`Image ${at + 1} of the result`}
          onOpen={setOpen}
        />
      ))}
      {open && (
        <ImageGallery images={[{ src: open, name: 'Tool result image' }]} index={0} onClose={() => setOpen(null)} />
      )}
    </div>
  );
}
