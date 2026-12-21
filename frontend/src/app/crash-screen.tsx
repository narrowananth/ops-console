import { Component, type ErrorInfo, type ReactNode, useEffect, useState } from 'react';
import { Button } from '../components/ui/button';
import { desktopBridge } from '../lib/desktop';

/** In the Desktop app, whether this window shows a Custom frontend, which a crash may come from. */
function useCustomFrontend(): boolean {
  const [custom, setCustom] = useState(false);
  useEffect(() => {
    let live = true;
    void desktopBridge()
      ?.frontend?.state()
      .then((state) => {
        if (live) setCustom(state.active.kind !== 'bundled');
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  return custom;
}

/**
 * The page instead of a blank window when the UI itself fails, as t3code's crash screen: Reload app, and in the Desktop
 * app showing a Custom frontend, Use bundled frontend.
 */
export function CrashScreen({ error }: { error: Error }) {
  const custom = useCustomFrontend();
  return (
    <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-3 px-8 text-center">
      <h1 className="m-0 text-lg font-semibold">Something went wrong.</h1>
      <p className="m-0 max-w-md text-[13px] break-words text-neutral-700">{error.message}</p>
      <div className="flex gap-2">
        <Button variant="primary" onClick={() => window.location.reload()}>
          Reload app
        </Button>
        {custom && <Button onClick={() => desktopBridge()?.frontend?.restoreBundled()}>Use bundled frontend</Button>}
      </div>
    </div>
  );
}

/** Catches what a page throws while it draws, so the window shows the crash screen. */
export class CrashBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: unknown): { error: Error } {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('the page crashed', error, info.componentStack);
  }

  override render(): ReactNode {
    return this.state.error ? <CrashScreen error={this.state.error} /> : this.props.children;
  }
}
