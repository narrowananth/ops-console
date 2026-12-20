import { AGENT_NAME, type Agent, type Message } from '@ops-console/shared';

/** A handoff keeps the newest turns up to this many characters. */
export const HANDOFF_LIMIT = 60_000;

/** One turn as text: its role, then its text, its plan and each step's one line; nothing for a turn with none. */
function turnText(message: Message, from: Agent): string | null {
  const lines = message.parts.flatMap((part) =>
    part.kind === 'text'
      ? [part.text.trim()]
      : part.kind === 'plan'
        ? [`Proposed plan:\n${part.text.trim()}`]
        : part.kind === 'step'
          ? [`- ${part.text.trim()}`]
          : [],
  );
  const body = lines.filter(Boolean).join('\n');
  if (body === '') return null;
  return `${message.role === 'user' ? 'Operator' : AGENT_NAME[from]}:\n${body}`;
}

/**
 * The turns of a Session the agent it moved to has not seen (Codex's thread, or the Claude Code transcript the other
 * agents share), as the text that opens its next run; null when there are none. Past `limit` characters the oldest
 * turns are left out, and the text says so (docs/specs/cross-agent-sessions.md).
 */
export function handoffText(from: Agent, to: Agent, unseen: Message[], limit = HANDOFF_LIMIT): string | null {
  const turns = unseen.flatMap((message) => turnText(message, from) ?? []);
  if (turns.length === 0) return null;
  const kept: string[] = [];
  let size = 0;
  for (const turn of [...turns].reverse()) {
    if (size + turn.length > limit && kept.length > 0) break;
    // One turn past the limit keeps its header and its end.
    kept.unshift(turn.length > limit ? `${turn.slice(0, turn.indexOf('\n') + 1)}…${turn.slice(-limit)}` : turn);
    size += turn.length;
  }
  const cut = kept.length < turns.length ? ' Its oldest turns are left out here.' : '';
  // The same agent in a new conversation: Cursor could not load the Session's earlier session.
  const lead =
    from === to
      ? `${HANDOFF_START}an earlier ${AGENT_NAME[from]} session to a new one, and you carry it on. What happened there, which you have not seen, follows.${cut}`
      : `${HANDOFF_START}${AGENT_NAME[from]} to ${AGENT_NAME[to]}, and you carry it on. What happened on ${AGENT_NAME[from]}, which you have not seen, follows.${cut}`;
  return [lead, '<earlier-turns>', kept.join('\n\n'), '</earlier-turns>'].join('\n');
}

const HANDOFF_START = 'This Session moved from ';
const HANDOFF_END = '</earlier-turns>\n\n';

/**
 * The user turn as the operator sent it: a turn that opened with a handoff keeps only what follows it, so the page
 * shows the operator's words and a later handoff never carries an earlier one.
 */
export function withoutHandoff(message: Message): Message {
  const first = message.parts[0];
  if (message.role !== 'user' || first?.kind !== 'text' || !first.text.startsWith(HANDOFF_START)) return message;
  const end = first.text.indexOf(HANDOFF_END);
  if (end < 0) return message;
  return {
    ...message,
    parts: [{ kind: 'text', text: first.text.slice(end + HANDOFF_END.length) }, ...message.parts.slice(1)],
  };
}

/** A turn's time to the second: Codex keeps a turn's start no finer. */
const secondOf = (message: Message): number => Math.floor(Date.parse(message.created_at) / 1000);

/**
 * The messages of `other` from the second of the last of `own` on: what the agent on `own`'s store has not seen. A
 * turn in that same second is counted, since a move to `own` came after its last turn.
 */
export function unseenTurns(own: Message[], other: Message[]): Message[] {
  const last = own.at(-1);
  if (!last) return other;
  return other.filter((message) => secondOf(message) >= secondOf(last));
}

/**
 * Both stores' turns in time order. `own` is the store of the Session's agent now, the one it moved to last, so where a
 * turn of each falls in the same second, `other`'s goes first.
 */
export function inTimeOrder(own: Message[], other: Message[]): Message[] {
  if (other.length === 0) return own;
  if (own.length === 0) return other;
  return [...other.map((message) => ({ message, rank: 0 })), ...own.map((message) => ({ message, rank: 1 }))]
    .map((one, at) => ({ ...one, at, second: secondOf(one.message) }))
    .sort((a, b) => a.second - b.second || a.rank - b.rank || a.at - b.at)
    .map((one) => one.message);
}
