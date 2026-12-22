import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query } from '@nestjs/common';
import {
  type Device,
  type DeviceSource,
  type DevicesSetting,
  type DevicesView,
  deviceActionSchema,
  deviceSourceInputSchema,
  devicesSettingSchema,
  Scope,
} from '@ops-console/shared';
import { parseInput } from '../common/errors';
import { RequiresScope } from '../remote/route-scope';
import { DevicesService } from './devices.service';

/** Settings › Devices: the Device hub, Agent device access, this machine's devices and the Device sources. */
@RequiresScope(Scope.Settings)
@Controller('devices')
export class DevicesController {
  constructor(@Inject(DevicesService) private readonly devices: DevicesService) {}

  /** `?fresh=true` reads the tool versions again. */
  @Get()
  async view(@Query('fresh') fresh?: string): Promise<{ data: DevicesView }> {
    return { data: await this.devices.view(fresh === 'true') };
  }

  @Patch('settings')
  setting(@Body() body: unknown): { data: DevicesSetting } {
    return { data: this.devices.updateSetting(parseInput(devicesSettingSchema.partial(), body, 'body')) };
  }

  @Post('local/:id/actions')
  @HttpCode(200)
  async act(@Param('id') id: string, @Body() body: unknown): Promise<{ data: Device }> {
    return { data: await this.devices.act(id, parseInput(deviceActionSchema, body, 'body')) };
  }

  @Post('sources')
  async add(@Body() body: unknown): Promise<{ data: DeviceSource }> {
    return { data: await this.devices.addSource(parseInput(deviceSourceInputSchema, body, 'body')) };
  }

  @Put('sources/:id')
  async update(@Param('id') id: string, @Body() body: unknown): Promise<{ data: DeviceSource }> {
    return { data: await this.devices.updateSource(id, parseInput(deviceSourceInputSchema, body, 'body')) };
  }

  @Delete('sources/:id')
  @HttpCode(204)
  async remove(@Param('id') id: string): Promise<void> {
    await this.devices.removeSource(id);
  }

  @Post('sources/:id/check')
  @HttpCode(200)
  async check(@Param('id') id: string): Promise<{ data: DeviceSource }> {
    return { data: await this.devices.check(id) };
  }

  @Post('sources/checks')
  @HttpCode(200)
  async checkAll(): Promise<{ data: DeviceSource[] }> {
    return { data: await this.devices.checkAll() };
  }
}
