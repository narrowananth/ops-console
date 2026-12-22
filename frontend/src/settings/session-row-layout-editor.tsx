import {
  addSessionRowSpacer,
  DEFAULT_SESSION_ROW_LAYOUT,
  moveSessionRowItem,
  SESSION_ROW_ITEM_LABELS,
  SESSION_ROW_LINES,
  type SessionRowLayout,
  type SessionRowLine,
} from '@ops-console/shared';
import { type KeyboardEvent, useState } from 'react';
import { Section } from '../app/page';
import { resetSessionRowLayout, setSessionRowLayout, useAppearance } from '../appearance/settings';
import { Button } from '../components/ui/button';

const LINE_LABELS: Record<SessionRowLine, string> = {
  top: 'Top line',
  middle: 'Middle line',
  bottom: 'Bottom line',
  hidden: 'Hidden',
};

type Spot = { line: SessionRowLine; index: number };

/**
 * Settings › Appearance › Session rows: drag a piece of a Sessions list row to another place or line, or to Hidden.
 * With the keyboard, Left and Right move the focused piece along its line, Up and Down to the line above or below.
 */
export function SessionRowLayoutSection() {
  const layout = useAppearance((state) => state.rowLayout);
  const [dragged, setDragged] = useState<Spot | null>(null);
  const [focus, setFocus] = useState<Spot | null>(null);
  const isDefault = JSON.stringify(layout) === JSON.stringify(DEFAULT_SESSION_ROW_LAYOUT);

  const move = (from: Spot, to: Spot) => {
    const item = layout[from.line][from.index];
    const next = moveSessionRowItem(layout, from, to);
    if (next === layout || item === undefined) return;
    setSessionRowLayout(next);
    // Focus follows the piece, so the arrow keys keep moving it.
    if (item === 'spacer') {
      if (to.line === 'hidden') return setFocus(null);
      const at = from.line === to.line && to.index > from.index ? to.index - 1 : to.index;
      return setFocus({ line: to.line, index: Math.min(at, next[to.line].length - 1) });
    }
    for (const line of SESSION_ROW_LINES) {
      const index = next[line].indexOf(item);
      if (index >= 0) return setFocus({ line, index });
    }
  };

  const onKey = (event: KeyboardEvent<HTMLButtonElement>, at: Spot) => {
    const lineIndex = SESSION_ROW_LINES.indexOf(at.line);
    const moves: Record<string, Spot | undefined> = {
      ArrowLeft: at.index > 0 ? { line: at.line, index: at.index - 1 } : undefined,
      ArrowRight: at.index < layout[at.line].length - 1 ? { line: at.line, index: at.index + 2 } : undefined,
      ArrowUp: lineIndex > 0 ? { line: SESSION_ROW_LINES[lineIndex - 1] as SessionRowLine, index: 999 } : undefined,
      ArrowDown:
        lineIndex < SESSION_ROW_LINES.length - 1
          ? { line: SESSION_ROW_LINES[lineIndex + 1] as SessionRowLine, index: 999 }
          : undefined,
    };
    if (!(event.key in moves)) return;
    event.preventDefault();
    const to = moves[event.key];
    if (to) move(at, to);
  };

  return (
    <div id="session-rows" className="mb-8 scroll-mt-6">
      <Section
        title="Session rows"
        sub="What each row in the Sessions list shows, and where. This browser keeps it."
        aside={
          <Button className="px-3 py-1.5 text-xs" disabled={isDefault} onClick={resetSessionRowLayout}>
            Reset rows
          </Button>
        }
      >
        <div className="flex flex-col gap-2 p-5">
          {SESSION_ROW_LINES.map((line) => (
            <fieldset
              key={line}
              aria-label={LINE_LABELS[line]}
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                if (dragged) move(dragged, { line, index: layout[line].length });
                setDragged(null);
              }}
              className={`flex min-h-10 flex-wrap items-center gap-1.5 rounded-lg border border-dashed px-2 py-1.5 ${
                line === 'hidden' ? 'border-neutral-300 bg-neutral-100' : 'border-divider bg-card'
              }`}
            >
              <span className="w-24 flex-none text-xs font-semibold text-neutral-700">{LINE_LABELS[line]}</span>
              {layout[line].map((item, index) => (
                <button
                  // biome-ignore lint/suspicious/noArrayIndexKey: spacers repeat; a piece's place is its identity here
                  key={`${item}-${index}`}
                  type="button"
                  draggable
                  aria-label={`${SESSION_ROW_ITEM_LABELS[item]}, ${LINE_LABELS[line]}, place ${index + 1}`}
                  title="Drag to move; or arrow keys"
                  ref={(node) => {
                    if (node && focus?.line === line && focus.index === index) {
                      node.focus();
                      setFocus(null);
                    }
                  }}
                  onDragStart={() => setDragged({ line, index })}
                  onDragEnd={() => setDragged(null)}
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    if (dragged) move(dragged, { line, index });
                    setDragged(null);
                  }}
                  onKeyDown={(event) => onKey(event, { line, index })}
                  className={`cursor-grab rounded-md border px-2 py-0.5 text-xs ${
                    item === 'spacer'
                      ? 'border-dashed border-neutral-400 text-neutral-600'
                      : 'border-line bg-surface text-text'
                  }`}
                >
                  {SESSION_ROW_ITEM_LABELS[item]}
                </button>
              ))}
              {line !== 'hidden' && (
                <Button
                  variant="plain"
                  className="ml-auto px-2 py-0.5 text-xs"
                  aria-label={`Add a spacer to the ${LINE_LABELS[line].toLowerCase()}`}
                  onClick={() => setSessionRowLayout(addSessionRowSpacer(layout, line))}
                >
                  + Spacer
                </Button>
              )}
            </fieldset>
          ))}
          <p className="m-0 text-xs text-neutral-700">
            A spacer pushes what follows it to the right. The title cannot be hidden.
          </p>
          <RowPreview layout={layout} />
        </div>
      </Section>
    </div>
  );
}

const SAMPLE: Record<string, string> = {
  repoIcon: '▣',
  repoName: 'checkout-api',
  status: 'Needs you',
  time: '5m',
  stateDot: '●',
  title: 'Fix 502 on /checkout',
  branch: 'fix/checkout-502',
  pullRequest: '#214',
  model: 'Opus 5.5',
};

/** A row drawn from the layout with sample text. */
function RowPreview({ layout }: { layout: SessionRowLayout }) {
  return (
    <section
      aria-label="Row preview"
      className="w-80 max-w-full rounded-md border border-line bg-surface px-2.5 py-1.75"
    >
      {(['top', 'middle', 'bottom'] as const).map((line) =>
        layout[line].length === 0 ? null : (
          <div key={line} className="flex items-center gap-1.5 text-xs">
            {layout[line].map((item, index) =>
              item === 'spacer' ? (
                // biome-ignore lint/suspicious/noArrayIndexKey: spacers repeat
                <span key={`spacer-${index}`} className="flex-1" />
              ) : (
                <span key={item} className={item === 'title' ? 'truncate font-medium' : 'text-neutral-700'}>
                  {SAMPLE[item]}
                </span>
              ),
            )}
          </div>
        ),
      )}
    </section>
  );
}
