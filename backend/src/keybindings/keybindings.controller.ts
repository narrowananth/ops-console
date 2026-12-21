import { Body, Controller, Get, HttpCode, Inject, Post } from '@nestjs/common';
import { type KeybindingsState, keybindingRuleSchema, keybindingSaveSchema, Scope } from '@ops-console/shared';
import { parseInput } from '../common/errors';
import { RequiresScope } from '../remote/route-scope';
import { KeybindingsService } from './keybindings.service';

@RequiresScope(Scope.Settings)
@Controller('keybindings')
export class KeybindingsController {
  constructor(@Inject(KeybindingsService) private readonly keybindings: KeybindingsService) {}

  @Get()
  get(): { data: KeybindingsState } {
    return { data: this.keybindings.read() };
  }

  @Post()
  @HttpCode(200)
  async save(@Body() body: unknown): Promise<{ data: KeybindingsState }> {
    return { data: await this.keybindings.save(parseInput(keybindingSaveSchema, body, 'body')) };
  }

  @Post('removals')
  @HttpCode(200)
  async remove(@Body() body: unknown): Promise<{ data: KeybindingsState }> {
    return { data: await this.keybindings.remove(parseInput(keybindingRuleSchema, body, 'body')) };
  }
}
