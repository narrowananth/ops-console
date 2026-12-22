import { type DynamicModule, Module } from '@nestjs/common';
import { ManagedPolicy } from '../policy/managed-policy';
import { AgentClisController } from './agent-clis.controller';
import { AGENT_CLI_HOST, type AgentCliHost, AgentClisService, MachineAgentCliHost } from './agent-clis.service';
import { INSTALLER, type Installer } from './installer';
import { UPDATE_POLICY, type UpdatePolicySource } from './policy';
import { MIRROR_RELEASES, type MirrorFactory, MirrorReleases, RELEASES, type ReleaseSource } from './releases';
import { NO_SAFETY, UPDATE_SAFETY, type UpdateSafety } from './update-safety';
import { UpdatesController } from './updates.controller';
import { UpdatesService } from './updates.service';

@Module({})
export class UpdatesModule {
  static forRoot(options: {
    releases: ReleaseSource;
    installer: Installer;
    /** The database copy and rollback watcher; none for a daemon with nothing installed to protect. */
    safety?: UpdateSafety;
    /** The Managed policy's `limits.updates`; the daemon's Managed policy by default. */
    policy?: UpdatePolicySource;
    mirror?: MirrorFactory;
    /** Finds, checks and updates the agents' CLIs; the operator's machine by default. */
    agentClis?: AgentCliHost;
  }): DynamicModule {
    return {
      module: UpdatesModule,
      controllers: [UpdatesController, AgentClisController],
      providers: [
        UpdatesService,
        AgentClisService,
        { provide: RELEASES, useValue: options.releases },
        { provide: INSTALLER, useValue: options.installer },
        { provide: UPDATE_SAFETY, useValue: options.safety ?? NO_SAFETY },
        {
          provide: UPDATE_POLICY,
          inject: [ManagedPolicy],
          useFactory: (managed: ManagedPolicy): UpdatePolicySource => options.policy ?? (() => managed.updatePolicy()),
        },
        {
          provide: MIRROR_RELEASES,
          useValue:
            options.mirror ?? ((feedUrl: string, organization: string) => new MirrorReleases(feedUrl, organization)),
        },
        { provide: AGENT_CLI_HOST, useValue: options.agentClis ?? new MachineAgentCliHost() },
      ],
      exports: [UpdatesService],
    };
  }
}
