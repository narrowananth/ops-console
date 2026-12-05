import type { WsEvent } from '@ops-console/shared';

export type Listener = (event: WsEvent) => void;

/** Everyone who wants each event the console's one socket brings: components while mounted, and `waitForEvent`. */
export const listeners = new Set<Listener>();
