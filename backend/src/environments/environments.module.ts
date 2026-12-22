import { type DynamicModule, Inject, Injectable, Module, type OnApplicationBootstrap } from '@nestjs/common';
import { AgentEnvironmentTools } from './agent-environment-tools';
import { DelegatedTasks } from './delegated-tasks';
import { EnvironmentHost } from './environment-host';
import { EnvironmentIdentity, MACHINE_FACTS, type ReadMachineFacts } from './environment-identity';
import {
  EnvironmentHostController,
  GuestController,
  SessionEnvironmentController,
} from './environment-routes.controller';
import { EnvironmentSockets } from './environment-sockets';
import { EnvironmentController, EnvironmentsController } from './environments.controller';
import { GuestLinks } from './guest-links';
import { DEFAULT_PROGRAMS } from './link-transports';
import { LINK_TOOLS, LinkedEnvironments, type LinkTools } from './linked-environments';
import { readMachineFacts } from './machine-facts';
import { MachineHandoffs } from './machine-handoff';

/** Connects the Linked environments once the daemon is up, so a slow SSH host never holds up its start. */
@Injectable()
class LinksStart implements OnApplicationBootstrap {
  constructor(@Inject(LinkedEnvironments) private readonly links: LinkedEnvironments) {}

  onApplicationBootstrap(): void {
    this.links.start();
  }
}

export type EnvironmentsParts = {
  /** The `ssh` and `wsl.exe` programs and the installer links use; tests give fakes. */
  tools?: LinkTools;
  /** Reads the host's facts for the Environment label and Machink kind; tests give fixed ones. */
  facts?: ReadMachineFacts;
};

/**
 * Environments (docs/specs/environments.md): this console's Environment, its Linked environments over a Console link,
 * SSH or WSL, the switcher's proxy, and what runs across them: Delegated tasks, Link requests, the Environment tools,
 * Machine handoff and Guest links.
 */
@Module({})
export class EnvironmentsModule {
  static forRoot(parts: EnvironmentsParts = {}): DynamicModule {
    return {
      module: EnvironmentsModule,
      global: true,
      controllers: [
        EnvironmentController,
        EnvironmentsController,
        EnvironmentHostController,
        SessionEnvironmentController,
        GuestController,
      ],
      providers: [
        { provide: LINK_TOOLS, useValue: parts.tools ?? { programs: DEFAULT_PROGRAMS } },
        { provide: MACHINE_FACTS, useValue: parts.facts ?? (() => readMachineFacts()) },
        EnvironmentIdentity,
        LinkedEnvironments,
        EnvironmentSockets,
        EnvironmentHost,
        DelegatedTasks,
        MachineHandoffs,
        GuestLinks,
        AgentEnvironmentTools,
        LinksStart,
      ],
      exports: [EnvironmentIdentity, LinkedEnvironments, DelegatedTasks, GuestLinks],
    };
  }
}
