/** One server-sent event: its `event:` name, if any, and its `data:` lines joined. */
export type SseEvent = { event: string | null; data: string };

/** Incremental SSE parser: feed decoded text chunks, get complete events. */
export class SseParser {
  private buffer = '';
  private event: string | null = null;
  private data: string[] = [];

  push(text: string): SseEvent[] {
    this.buffer += text;
    const events: SseEvent[] = [];
    for (;;) {
      const end = this.buffer.search(/\r\n|\r|\n/);
      // A lone \r at the end may be the first half of \r\n: wait for the next chunk.
      if (end < 0 || (end === this.buffer.length - 1 && this.buffer[end] === '\r')) break;
      const line = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + (this.buffer.startsWith('\r\n', end) ? 2 : 1));
      if (line === '') {
        if (this.data.length > 0) events.push({ event: this.event, data: this.data.join('\n') });
        this.event = null;
        this.data = [];
        continue;
      }
      if (line.startsWith(':')) continue;
      const colon = line.indexOf(':');
      const field = colon < 0 ? line : line.slice(0, colon);
      let value = colon < 0 ? '' : line.slice(colon + 1);
      if (value.startsWith(' ')) value = value.slice(1);
      if (field === 'event') this.event = value;
      else if (field === 'data') this.data.push(value);
    }
    return events;
  }

  /** The event a stream that ended without a blank line still held. */
  end(): SseEvent[] {
    const events = this.push('\n\n');
    this.buffer = '';
    return events;
  }
}

/** The events of a streamed answer body, as they arrive; `onChunk` hears each chunk. */
export async function* sseEvents(body: ReadableStream<Uint8Array>, onChunk: () => void): AsyncGenerator<SseEvent> {
  const parser = new SseParser();
  const decoder = new TextDecoder();
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      onChunk();
      yield* parser.push(decoder.decode(value, { stream: true }));
    }
    yield* parser.push(decoder.decode());
    yield* parser.end();
  } finally {
    // An answer abandoned midway (Claude Code went away) closes the provider's stream.
    await reader.cancel().catch(() => {});
  }
}
