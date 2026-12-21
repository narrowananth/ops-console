import { pipeline, type Readable, Transform } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { hasSecrets, SecretStream } from './secret-values';

type ServedFile = { stream: Readable; type: string; size: number };

const isText = (type: string) => type.startsWith('text/') || /json|xml|javascript/.test(type);

/** Whether a file of `type` is sent masked: text, while the console holds stored secret values. */
export function masks(type: string): boolean {
  return isText(type) && hasSecrets();
}

/** A file the console opens: text with its secret values masked, so its length is no longer known; the rest as it is. */
export function maskFile(file: ServedFile): { stream: Readable; type: string; size: number | undefined } {
  if (!masks(file.type)) return file;
  const masking = new SecretStream();
  const decoder = new StringDecoder('utf8');
  const masked = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      const text = masking.push(decoder.write(chunk));
      if (text) this.push(text);
      done();
    },
    flush(done) {
      const text = masking.push(decoder.end()) + masking.end();
      if (text) this.push(text);
      done();
    },
  });
  return { stream: pipeline(file.stream, masked, () => {}), type: file.type, size: undefined };
}
