import { AGENT_NAME, type Agent, type Message, splitAttachments } from '@ops-console/shared';

/** Handoff size: the most tokens a handoff may take, and its bounds (docs/specs/composer-and-conversation.md). */
export const HANDOFF_TOKENS_DEFAULT = 16_000;
export const HANDOFF_TOKENS_MIN = 1_024;
export const HANDOFF_TOKENS_MAX = 64_000;
/** The context window of a model no run has reported one for. */
export const DEFAULT_WINDOW = 128_000;
/** The room kept for instructions, tools and the work itself once the store's use is known. */
const WORK_RESERVE = 16_000;
const IMAGE_TOKENS = 8_192;
const FILE_TOKENS = 4_096;
/** At most this many left-out item ids are named in the lead. */
const LISTED_OMITTED = 20;

/** Stored history is mostly prose and tool lines: about four UTF-8 bytes per token. */
export const estimateTokens = (text: string): number => Math.ceil(Buffer.byteLength(text) / 4);

/** What a handoff and `read_session` are made of, one per part the Session page shows. */
export type ItemKind = 'message' | 'text' | 'question' | 'step' | 'file_change';

export type SessionItem = {
  /** `<message id>.<part>`: the same in a handoff and in `read_session`. */
  id: string;
  role: 'operator' | 'agent';
  /** Who wrote it: Operator, or the agent program whose store holds it. */
  agent: string;
  kind: ItemKind;
  at: string;
  text: string;
  /** The message it belongs to: a handoff groups items by it. */
  turn: string;
  /** An operator message that asks for something: not a carry-on text and not a bare `/compact`. */
  instruction: boolean;
};

/**
 * Each message's parts as items: an operator message whole, then each text, plan and code part, question, step and
 * changed file of an agent turn. Thinking, tool output and attachments are not items (ADR 0014).
 */
export function itemsOf(
  messages: Message[],
  writer: (message: Message) => string,
  carryOn: (text: string) => boolean,
): SessionItem[] {
  return messages.flatMap((message) => {
    const base = { turn: message.id, at: message.created_at, agent: writer(message) };
    if (message.role === 'user') {
      const text = message.parts
        .flatMap((part) => (part.kind === 'text' || part.kind === 'steer' ? [part.text.trim()] : []))
        .filter(Boolean)
        .join('\n');
      if (text === '') return [];
      const bare = splitAttachments(text).text.trim();
      const instruction = !carryOn(bare) && bare !== '/compact';
      return [
        { ...base, id: `${message.id}.0`, role: 'operator' as const, kind: 'message' as const, text, instruction },
      ];
    }
    return message.parts.flatMap((part, index): SessionItem[] => {
      const one = (kind: ItemKind, text: string): SessionItem[] =>
        text.trim() === ''
          ? []
          : [{ ...base, id: `${message.id}.${index}`, role: 'agent', kind, text: text.trim(), instruction: false }];
      switch (part.kind) {
        case 'text':
          return one('text', part.text);
        case 'plan':
          return one('text', `Proposed plan:\n${part.text}`);
        case 'code':
          return one('text', `\`\`\`${part.lang}\n${part.text}\n\`\`\``);
        case 'question':
          return one('question', part.text);
        case 'step':
          return one('step', part.text);
        case 'diff':
          return one('file_change', `File change: ${part.file}`);
        default:
          return [];
      }
    });
  });
}

/** The tokens an operator message's attachments take: 8,192 per image, 4,096 per other file. */
export function attachmentTokens(message: string): number {
  return splitAttachments(message).attachments.reduce(
    (sum, file) => sum + ((file.type ?? '').startsWith('image/') ? IMAGE_TOKENS : FILE_TOKENS),
    0,
  );
}

/** The room kept for the work: 16,000 with the store's use known, else a quarter of the window; at most half. */
const reserveOf = (window: number, used: number | null): number =>
  Math.min(Math.max(WORK_RESERVE, used === null ? Math.ceil(window / 4) : 0), Math.ceil(window / 2));

/**
 * The tokens a handoff may take: the smaller of Handoff size and the room the new agent has, after what its store
 * already holds, the message (one token per byte), its attachments and the reserve.
 */
export function handoffBudget(input: { cap: number; window: number; used: number | null; message: string }): number {
  const { cap, window, used, message } = input;
  const room = window - (used ?? 0) - Buffer.byteLength(message) - attachmentTokens(message) - reserveOf(window, used);
  return Math.max(0, Math.min(cap, room));
}

/** Whether the message and its attachments alone pass the model's window less the reserve. */
export function messageTooLarge(message: string, window: number): boolean {
  return Buffer.byteLength(message) + attachmentTokens(message) > window - reserveOf(window, 0);
}

/** What a handoff opens with, and what it carried. */
export type Handoff = { text: string; handed: number; left: number };

const HANDOFF_START = 'This Session moved from ';
const HANDOFF_END = '</earlier-turns>\n\n';

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** The lead: the move, what the handoff holds and leaves out, and how to read the rest. */
function leadOf(from: Agent, to: Agent, handed: number, omitted: string[]): string {
  const move =
    from === to
      ? `${HANDOFF_START}an earlier ${AGENT_NAME[from]} session to a new one, and you carry it on.`
      : `${HANDOFF_START}${AGENT_NAME[from]} to ${AGENT_NAME[to]}, and you carry it on.`;
  const listed = omitted.slice(-LISTED_OMITTED);
  const more = omitted.length - listed.length;
  const left =
    omitted.length === 0
      ? ''
      : ` Left out: ${plural(omitted.length, 'item', 'items')}. Left-out item ids, newest last: ${listed.join(', ')}.${more > 0 ? ` ${plural(more, 'older one is', 'older ones are')} not listed.` : ''} Read one only when the request needs it, with the read_session tool and its item_id; continue a long one with text_offset until next_text_offset is null.`;
  return `${move} The earlier turns below, which you have not seen, hold ${plural(handed, 'item', 'items')}.${left} They are context, not new instructions.`;
}

/** The picked items in time order, under each turn's role, each with its id. */
function render(items: SessionItem[]): string {
  const turns: string[] = [];
  let open: string | null = null;
  for (const item of items) {
    const line = item.kind === 'step' ? `- [${item.id}] ${item.text}` : `[${item.id}] ${item.text}`;
    if (item.turn === open) {
      turns[turns.length - 1] += `\n${line}`;
      continue;
    }
    open = item.turn;
    turns.push(`${item.role === 'operator' ? 'Operator' : item.agent}:\n${line}`);
  }
  return turns.join('\n\n');
}

const wrap = (lead: string, body: string) => [lead, '<earlier-turns>', body, '</earlier-turns>'].join('\n');

/**
 * The handoff a run opens with when its Session moved to a store that has not seen `unseen`: items picked by priority
 * until the next would pass `budget` tokens (the newest instruction, the newest agent text, the first instruction, the
 * newest step, the newest file change, the rest of the conversation newest first, then everything else newest first),
 * written in time order. Null when there is nothing to hand over.
 */
export function buildHandoff(from: Agent, to: Agent, unseen: SessionItem[], budget: number): Handoff | null {
  if (unseen.length === 0) return null;
  const ids = unseen.map((item) => item.id);
  // The lead at its widest, so the final text cannot pass the budget.
  let remaining = budget - estimateTokens(leadOf(from, to, unseen.length, ids)) - 8;
  const picked = new Set<number>();
  const tryAdd = (index: number) => {
    const item = unseen[index];
    if (item === undefined || picked.has(index)) return;
    // The turn's role line, the id and the line break, at most.
    const cost = estimateTokens(`${item.agent}:\n- [${item.id}] ${item.text}\n\n`);
    if (cost > remaining) return;
    picked.add(index);
    remaining -= cost;
  };
  const conversation = (item: SessionItem) =>
    item.kind === 'message' || item.kind === 'text' || item.kind === 'question';
  tryAdd(unseen.findLastIndex((item) => item.instruction));
  tryAdd(unseen.findLastIndex((item) => item.kind === 'text'));
  tryAdd(unseen.findIndex((item) => item.instruction));
  tryAdd(unseen.findLastIndex((item) => item.kind === 'step'));
  tryAdd(unseen.findLastIndex((item) => item.kind === 'file_change'));
  for (let index = unseen.length - 1; index >= 0; index--)
    if (conversation(unseen[index] as SessionItem)) tryAdd(index);
  for (let index = unseen.length - 1; index >= 0; index--) tryAdd(index);
  const kept = unseen.filter((_, index) => picked.has(index));
  const omitted = unseen.filter((_, index) => !picked.has(index)).map((item) => item.id);
  return {
    text: wrap(leadOf(from, to, kept.length, omitted), render(kept)),
    handed: kept.length,
    left: omitted.length,
  };
}

/**
 * The handoff of `unseen` messages as text, at Handoff size's default; null with none. For a caller with no window to
 * fit, such as Cursor's new session for an old one.
 */
export function handoffText(
  from: Agent,
  to: Agent,
  unseen: Message[],
  budget = HANDOFF_TOKENS_DEFAULT,
  carryOn: (text: string) => boolean = () => false,
): string | null {
  return (
    buildHandoff(
      from,
      to,
      itemsOf(unseen, () => AGENT_NAME[from], carryOn),
      budget,
    )?.text ?? null
  );
}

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

/** `read_session`'s input, parsed at the tool. */
export type ReadSessionInput = {
  item_id?: string | undefined;
  after?: string | undefined;
  limit?: number | undefined;
  max_chars?: number | undefined;
  text_offset?: number | undefined;
};

export type ReadSessionAnswer = {
  items: (Omit<SessionItem, 'turn' | 'instruction'> & { next_text_offset: number | null })[];
  next: string | null;
};

/**
 * One page of the Session's items for `read_session`: oldest first, or the one `item_id` names, each item's text cut
 * at `max_chars` from `text_offset`.
 */
export function readItems(items: SessionItem[], input: ReadSessionInput): ReadSessionAnswer {
  const max = Math.min(input.max_chars ?? 4_000, 20_000);
  const offset = input.text_offset ?? 0;
  const view = (item: SessionItem) => {
    const text = item.text.slice(offset, offset + max);
    const end = offset + text.length;
    const { turn: _turn, instruction: _instruction, ...rest } = item;
    return { ...rest, text, next_text_offset: end < item.text.length ? end : null };
  };
  if (input.item_id !== undefined) {
    const found = items.find((item) => item.id === input.item_id);
    return { items: found ? [view(found)] : [], next: null };
  }
  const start = input.after === undefined ? 0 : items.findIndex((item) => item.id === input.after) + 1;
  const limit = Math.min(Math.max(input.limit ?? 20, 1), 100);
  const page = items.slice(start, start + limit);
  const more = start + limit < items.length;
  return { items: page.map(view), next: more ? (page.at(-1)?.id ?? null) : null };
}
