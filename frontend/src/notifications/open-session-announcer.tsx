import { RunOutcome, SessionState } from '@ops-console/shared';
import { useEffect, useRef } from 'react';
import { useLiveEvent } from '../lib/live';
import { useRepoSessions } from '../lib/queries';
import { STATUS_TEXT, useLiveRegion } from './live-region';
import { useScreenReaderLevel } from './settings';

/** Long enough for a screen reader to finish a short label before the next one. */
const ACTIVITY_GAP_MS = 2_000;
/** A message read out holds back the steps behind it this long per character, up to 15 seconds. */
const MESSAGE_HOLD_MS_PER_CHARACTER = 50;
const MESSAGE_HOLD_MAX_MS = 15_000;
const ACTIVITY_MAX_LENGTH = 120;
const MESSAGE_MAX_LENGTH = 2_000;
/** The heading the conversation gives the agent's messages. */
const MESSAGE_AUTHOR = 'Agent';

const holdAfter = (text: string) =>
  Math.min(MESSAGE_HOLD_MAX_MS, Math.max(ACTIVITY_GAP_MS, text.length * MESSAGE_HOLD_MS_PER_CHARACTER));

/** Markdown read as plain words: no fences, marks, link targets or table rules. */
export function plainText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/^\s*\|?[\s:|-]+\|?\s*$/gm, '')
    .replace(/[*_`~|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** `text` cut to `max` characters with an ellipsis; one of a message ends with a pointer to the Session. */
function cut(text: string, max: number, more: string): string {
  return text.length <= max ? text : `${text.slice(0, max).trimEnd()}${more}`;
}

/** One write, since a second write to a region replaces the first before it is heard. */
const asOne = (texts: string[]) =>
  texts.map((text, index) => (index === texts.length - 1 || /[.!?:…]$/.test(text) ? text : `${text}.`)).join(' ');

/**
 * The open Session's polite live regions, as t3code's thread activity announcer. Status only says a turn starting,
 * needing the operator, and ending. Status and messages adds what the agent writes before its last message. Everything
 * adds each step. The first state seen is a silent baseline, so opening a Session replays nothing.
 */
export function OpenSessionAnnouncer({ sessionId }: { sessionId: string }) {
  const [level] = useScreenReaderLevel();
  const status = useLiveRegion();
  const detail = useLiveRegion();
  const memory = useRef<{ state: SessionState | null; turn: boolean; said: Set<string> }>({
    state: null,
    turn: false,
    said: new Set(),
  });
  /** Each part's kind and text as it streams, by message and index. */
  const parts = useRef(new Map<string, { kind: string; text: string }>()).current;
  const step = useRef<{ quietUntil: number; waiting: ReturnType<typeof setTimeout> | null }>({
    quietUntil: 0,
    waiting: null,
  });

  // A Session starts from its state when it opens (the page keys this by Session): nothing before is read out.
  useEffect(() => {
    memory.current = { state: null, turn: false, said: new Set() };
    parts.clear();
    status.clear();
    detail.clear();
    return () => {
      if (step.current.waiting) clearTimeout(step.current.waiting);
      step.current = { quietUntil: 0, waiting: null };
    };
  }, [parts, status, detail]);

  // The baseline is the state the Sessions list reads first, once it has.
  const listed = useRepoSessions().data?.find((one) => one.id === sessionId)?.state;
  useEffect(() => {
    if (listed === undefined || memory.current.state !== null) return;
    memory.current.state = listed;
    memory.current.turn = listed !== SessionState.Idle && listed !== SessionState.Failed;
  }, [listed]);

  const writeDetail = (text: string, quietMs: number) => {
    detail.announce(text);
    step.current.quietUntil = Date.now() + quietMs;
  };
  const sayStatus = (text: string) => {
    status.announce(text);
    step.current.quietUntil = Math.max(step.current.quietUntil, Date.now() + ACTIVITY_GAP_MS);
  };
  const sayStep = (label: string) => {
    const now = step.current;
    if (now.waiting) clearTimeout(now.waiting);
    now.waiting = null;
    const wait = now.quietUntil - Date.now();
    if (wait <= 0) return writeDetail(label, ACTIVITY_GAP_MS);
    // A newer step takes the place of one still waiting its turn.
    now.waiting = setTimeout(() => {
      now.waiting = null;
      writeDetail(label, ACTIVITY_GAP_MS);
    }, wait);
  };

  useLiveEvent((event) => {
    const own = memory.current;
    switch (event.event) {
      case 'session.updated': {
        if (event.data.session_id !== sessionId) return;
        const before = own.state;
        own.state = event.data.state;
        if (before === null) return;
        // A turn starts when the Session goes to work from rest; coming back from a request is the same turn.
        if (event.data.state === SessionState.Working && !own.turn) {
          own.turn = true;
          sayStatus(STATUS_TEXT.working);
        }
        if (event.data.state !== SessionState.Working && step.current.waiting) {
          clearTimeout(step.current.waiting);
          step.current.waiting = null;
        }
        return;
      }
      case 'approval.requested':
      case 'question.asked':
      case 'secret.requested': {
        if (event.data.session_id !== sessionId) return;
        const approval = event.event === 'approval.requested';
        const key = approval ? `approval:${event.data.approval_id}` : `input:${event.data.request_id}`;
        if (own.said.has(key)) return;
        own.said.add(key);
        sayStatus(approval ? STATUS_TEXT.approval : STATUS_TEXT.input);
        return;
      }
      case 'session.finished': {
        if (event.data.session_id !== sessionId || !own.turn) return;
        own.turn = false;
        const stopped = event.data.outcome === RunOutcome.Stopped || event.data.outcome === RunOutcome.Paused;
        sayStatus(
          stopped ? STATUS_TEXT.stopped : event.data.status === 'failed' ? STATUS_TEXT.failed : STATUS_TEXT.done,
        );
        return;
      }
      case 'session.output': {
        const { session_id, message_id, part_index, part } = event.data;
        if (session_id !== sessionId) return;
        const fresh = !parts.has(`${message_id}:${part_index}`);
        parts.set(`${message_id}:${part_index}`, {
          kind: part.kind,
          text: part.kind === 'text' || part.kind === 'step' ? part.text : '',
        });
        if (level === 'status' || !own.turn || own.state !== SessionState.Working || !fresh) return;
        // A text part is finished once the agent goes on to the next part; its closing reply never is.
        const earlier = parts.get(`${message_id}:${part_index - 1}`);
        const key = `message:${message_id}:${part_index - 1}`;
        const messages: string[] = [];
        if (earlier?.kind === 'text' && !own.said.has(key)) {
          own.said.add(key);
          const words = plainText(earlier.text);
          if (words !== '') {
            messages.push(`${MESSAGE_AUTHOR}: ${cut(words, MESSAGE_MAX_LENGTH, ' More in the Session.')}`);
          }
        }
        if (messages.length > 0) {
          const text = asOne(messages);
          writeDetail(text, holdAfter(text));
        }
        if (level === 'everything' && part.kind === 'step') {
          const label = cut(part.text.replace(/\s+/g, ' ').trim(), ACTIVITY_MAX_LENGTH, '…');
          if (label !== '') sayStep(label);
        }
        return;
      }
    }
  });

  // No role="status": Orca maps it to a status bar in Chromium and drops its updates.
  return (
    <>
      <div ref={detail.attach} aria-live="polite" data-testid="session-detail-announcer" className="sr-only" />
      <div ref={status.attach} aria-live="polite" data-testid="session-status-announcer" className="sr-only" />
    </>
  );
}
