import { type DynamicModule, Module } from '@nestjs/common';
import { ActionLogService } from '../action-log/action-log.service';
import { GuestTokens } from './guest-tokens';
import { PairedDevices } from './paired-devices';
import { PairingCodes, SocketTickets } from './pairing-codes';
import { RemoteAccessController } from './remote-access.controller';
import { REMOTE_LAN, RemoteAccess } from './remote-access.service';
import { TAILSCALE, type Tailscale } from './tailscale';

/** Remote access and pairing (ADR 0003). Part of every daemon, since the auth middleware asks it about each request. */
@Module({})
export class RemoteModule {
  static forRoot(tailscale: Tailscale, lan: boolean | null = null): DynamicModule {
    return {
      module: RemoteModule,
      global: true,
      controllers: [RemoteAccessController],
      providers: [
        PairedDevices,
        GuestTokens,
        RemoteAccess,
        ActionLogService,
        { provide: PairingCodes, useValue: new PairingCodes() },
        { provide: SocketTickets, useValue: new SocketTickets() },
        { provide: TAILSCALE, useValue: tailscale },
        { provide: REMOTE_LAN, useValue: lan },
      ],
      exports: [PairedDevices, GuestTokens, RemoteAccess],
    };
  }
}
