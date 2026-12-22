import { type DynamicModule, Inject, Injectable, Module } from '@nestjs/common';
import { AgentRuntime } from '../agent/runtime';
import { DEVICE_FETCH, type DeviceFetch } from './device-sources';
import { DevicesController } from './devices.controller';
import { DevicesService } from './devices.service';
import { DEVICE_RUNNER, type DeviceRunner, ExecDeviceRunner } from './local-devices';

/** Hands the device tools to the agent runtime, which offers them while Agent device access is on. */
@Injectable()
class DeviceToolsLink {
  constructor(@Inject(DevicesService) devices: DevicesService, @Inject(AgentRuntime) runtime: AgentRuntime) {
    runtime.setDeviceTools({
      offers: () => devices.agentAccess(),
      devices: () => devices.devices(),
      act: (id, input) => devices.act(id, input),
      openUrl: (id, url) => devices.openUrl(id, url),
      screenshot: (id) => devices.screenshot(id),
    });
  }
}

/** Devices: simulators and emulators, Device sources, and the agents' device tools. Needs the Agent module. */
@Module({})
export class DevicesModule {
  static forRoot(config: { runner?: DeviceRunner; fetch?: DeviceFetch } = {}): DynamicModule {
    return {
      module: DevicesModule,
      controllers: [DevicesController],
      providers: [
        { provide: DEVICE_RUNNER, useValue: config.runner ?? new ExecDeviceRunner() },
        { provide: DEVICE_FETCH, useValue: config.fetch ?? ((url: string, init: RequestInit) => fetch(url, init)) },
        DevicesService,
        DeviceToolsLink,
      ],
    };
  }
}
