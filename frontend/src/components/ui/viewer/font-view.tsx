import { useEffect, useState } from 'react';
import { ZoomText } from './zoom-text';

const SIZES = [12, 16, 24, 36, 56];
const SAMPLE = 'The quick brown fox jumps over the lazy dog';
const CHARACTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz 0123456789 !?&@#%()[]{}<>+-=*/.,:;\'"';

let loaded = 0;

/**
 * A font file drawn in its own face: a line the operator can rewrite at five sizes, and its letters and figures. The
 * face is added to the page under a name of its own and taken off again when the view closes.
 */
export function FontView({ file, name }: { file: Blob; name: string }) {
  const [family, setFamily] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sample, setSample] = useState(SAMPLE);
  useEffect(() => {
    let face: FontFace | null = null;
    let gone = false;
    const named = `ops-console-preview-${++loaded}`;
    file
      .arrayBuffer()
      .then((bytes) => new FontFace(named, bytes).load())
      .then(
        (ready) => {
          if (gone) return;
          face = ready;
          document.fonts.add(ready);
          setFamily(named);
        },
        (failure: unknown) => setError(failure instanceof Error ? failure.message : String(failure)),
      );
    return () => {
      gone = true;
      if (face) document.fonts.delete(face);
    };
  }, [file]);
  if (error)
    return (
      <p role="alert" className="m-0 p-6 text-sm text-accent-700">
        Could not read the font: {error}
      </p>
    );
  if (family === null) return <p className="m-0 p-6 text-sm text-neutral-700">Loading the font…</p>;
  return (
    <ZoomText label="Font">
      <div className="flex w-full flex-col gap-4 p-6" style={{ fontFamily: `"${family}"` }}>
        <input
          aria-label="Sample text"
          value={sample}
          onChange={(event) => setSample(event.target.value)}
          className="rounded-md border border-line bg-card px-2 py-1 font-sans text-xs text-text"
        />
        {SIZES.map((px) => (
          <p key={px} className="m-0 flex items-baseline gap-3 leading-tight">
            <span className="w-10 flex-none font-sans text-[11px] text-neutral-600">{px}px</span>
            <span style={{ fontSize: px }}>{sample || name}</span>
          </p>
        ))}
        <p data-testid="font-characters" className="m-0 border-t border-line pt-4 text-2xl leading-relaxed break-all">
          {CHARACTERS}
        </p>
      </div>
    </ZoomText>
  );
}
