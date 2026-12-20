import type { LocalToolId } from '@ops-console/shared';
import { MachineHost, onPath } from '../machine/local-tools';
import { type InstallRoute, installRoute } from '../machine/package-manager';

export const PROGRAM_INSTALLER = Symbol('PROGRAM_INSTALLER');

/**
 * How a Connector installs a program it needs, by the route Integrations uses for the same program. On macOS that is
 * Homebrew through the Connector tools; elsewhere Homebrew on Linux, winget, or the program's own release. Tests pass a
 * fake with the OS they test.
 */
export interface ProgramInstaller {
  readonly platform: string;
  /** How this machine installs `id` now. */
  route(id: LocalToolId): Promise<InstallRoute>;
  install(route: InstallRoute): Promise<void>;
}

export class MachineProgramInstaller implements ProgramInstaller {
  readonly platform = process.platform;
  private readonly host = new MachineHost();

  async route(id: LocalToolId): Promise<InstallRoute> {
    const brew = (await onPath('brew', await this.host.loginPath())) !== null;
    return installRoute(id, this.platform, brew);
  }

  async install(route: InstallRoute): Promise<void> {
    await this.host.install(route, { ...process.env, PATH: await this.host.loginPath() }, () => {});
  }
}
