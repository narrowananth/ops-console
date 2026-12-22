import { type DynamicModule, Module } from '@nestjs/common';
import { ActionLogService } from '../action-log/action-log.service';
import { WsHub } from '../common/ws-hub';
import { STORE, type Store } from '../db/store';
import { DeviceProofs } from './device-proof';
import { GuestTokens } from './guest-tokens';
import { PairedDevices } from './paired-devices';
import { MediaTickets, PairingCodes, SocketTickets } from './pairing-codes';
import { RemoteAccessController } from './remote-access.controller';
import { REMOTE_LAN, RemoteAccess } from './remote-access.service';
import { ScriptTokens } from './script-tokens';
import { SignInCodes, SignIns } from './sign-ins';
import { SignInsController } from './sign-ins.controller';
import { TAILSCALE, type Tailscale } from './tailscale';

/** Remote access and pairing (ADR 0003). Part of every daemon, since the auth middleware asks it about each request. */
@Module({})
export class RemoteModule {
  static forRoot(tailscale: Tailscale, lan: boolean | null = null): DynamicModule {
    return {
      module: RemoteModule,
      global: true,
      controllers: [RemoteAccessController, SignInsController],
      providers: [
        PairedDevices,
        GuestTokens,
        RemoteAccess,
        SignIns,
        ScriptTokens,
        ActionLogService,
        {
          provide: PairingCodes,
          inject: [STORE, WsHub],
          useFactory: (store: Store, hub: WsHub) =>
            new PairingCodes(store, (id, change) =>
              hub.publish(
                { event: 'pairing_code.changed', at: new Date().toISOString(), data: { id, change } },
                'loopback',
              ),
            ),
        },
        { provide: SocketTickets, useValue: new SocketTickets() },
        { provide: MediaTickets, useValue: new MediaTickets() },
        { provide: SignInCodes, useValue: new SignInCodes() },
        { provide: DeviceProofs, useValue: new DeviceProofs() },
        { provide: TAILSCALE, useValue: tailscale },
        { provide: REMOTE_LAN, useValue: lan },
      ],
      exports: [PairedDevices, GuestTokens, RemoteAccess, SignIns, ScriptTokens, MediaTickets, DeviceProofs],
    };
  }
}
