import { spawn } from 'node:child_process';
import { z } from 'zod';
import type { DaemonSpec } from './daemon-spec';

const portSchema = z.coerce.number().int().min(1).max(65535);

/** What `serve` needs from the machine: the daemon to run and whether one already answers. */
export type ServeHost = {
  spec: DaemonSpec;
  running: () => Promise<{ pid: number; port: number } | null>;
  out: (text: string) => void;
  err: (text: string) => void;
};

/**
 * `ops-console serve [--port <n>]`: runs the daemon in this terminal, for containers, CI and hosts with no service
 * manager. Its log goes to the terminal, not the service log; Ctrl-C or SIGTERM stops it. Refuses while a daemon
 * already runs, since both would hold the data folder. Exits with the daemon's code.
 */
export async function serve(args: string[], host: ServeHost): Promise<number> {
  const env: NodeJS.ProcessEnv = { ...process.env, ...host.spec.env };
  // Nothing appends this run's output to the service log, so the daemon must not rotate it. A shell the console started
  // names that log too.
  delete env.OPS_CONSOLE_LOG_FILE;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--port') {
      const port = portSchema.safeParse(args[++i]);
      if (!port.success) {
        host.err('--port needs a port number from 1 to 65535.');
        return 2;
      }
      env.OPS_CONSOLE_PORT = String(port.data);
    } else {
      host.err(`Unknown option ${arg}. Usage: ops-console serve [--port <n>]`);
      return 2;
    }
  }
  const running = await host.running();
  if (running) {
    host.err(
      `ops-console is already running (pid ${running.pid}, port ${running.port}). Run ops-console stop first to serve in this terminal.`,
    );
    return 1;
  }
  host.out('Serving in the foreground. Ctrl-C stops it.');
  const child = spawn(host.spec.program, host.spec.args, {
    cwd: host.spec.workingDir,
    env,
    stdio: 'inherit',
  });
  const forward = (signal: NodeJS.Signals) => () => {
    child.kill(signal);
  };
  const onInt = forward('SIGINT');
  const onTerm = forward('SIGTERM');
  process.on('SIGINT', onInt);
  process.on('SIGTERM', onTerm);
  try {
    return await new Promise<number>((resolve) => {
      child.on('error', (error) => {
        host.err(`Could not start the daemon: ${error.message}`);
        resolve(1);
      });
      child.on('exit', (code, signal) => resolve(code ?? (signal === 'SIGINT' || signal === 'SIGTERM' ? 0 : 1)));
    });
  } finally {
    process.off('SIGINT', onInt);
    process.off('SIGTERM', onTerm);
  }
}
