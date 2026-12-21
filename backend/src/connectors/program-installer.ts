import type { LocalToolId } from '@ops-console/shared';
import { withAdminPath } from '../common/admin-path';
import { linuxSystem, MachineHost, onPath } from '../machine/local-tools';
import { type InstallRoute, installRoute } from '../machine/package-manager';

export const PROGRAM_INSTALLER = Symbol('PROGRAM_INSTALLER');

/**
 * How a Connector installs a program it needs, by the route Integrations uses for the same program. On macOS that is
 * Homebrew through the Connector tools; elsewhere winget, the distribution's packages, or the vendor's own build. Tests
 * pass a fake with the OS they test.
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
    const searchPath = await this.host.loginPath();
    const brew = (await onPath('brew', searchPath)) !== null;
    const linux = await linuxSystem(this.platform, searchPath, await this.host.osRelease());
    return installRoute(id, this.platform, brew, process.arch, linux);
  }

  async install(route: InstallRoute): Promise<void> {
    await this.host.install(route, { ...process.env, PATH: withAdminPath(await this.host.loginPath()) }, () => {});
  }
}
