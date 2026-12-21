import { pathToFileURL } from 'node:url';

/** A web page the OS hands the app as the default browser: `http:` and `https:` links. */
export function isWebLink(raw: string): boolean {
  try {
    const { protocol } = new URL(raw);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

/** An HTML file opened with the app, as a browser takes one. */
export function isWebPageFile(file: string): boolean {
  return /\.x?html?$/i.test(file);
}

export function webPageFileUrl(file: string): string {
  return pathToFileURL(file).href;
}

/**
 * Web pages the OS sent the app while it is the default browser, held until the main window's page says it can show
 * them (its console is connected), then handed to it in order, as t3code's queue. Readiness ends when the page
 * navigates, crashes or closes.
 */
export class WebLinks {
  private readonly pending: string[] = [];
  private ready = false;

  constructor(
    private readonly deliver: (url: string) => void,
    private readonly activate: () => void,
  ) {}

  receive(url: string): void {
    this.pending.push(url);
    this.flush();
    // macOS sends no `activate` with a link: bring the window up either way.
    this.activate();
  }

  setReady(ready: boolean): void {
    this.ready = ready;
    this.flush();
  }

  private flush(): void {
    if (!this.ready) return;
    for (const url of this.pending.splice(0)) this.deliver(url);
  }
}
