import { Body, Controller, Get, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { answerSecretRequestSchema, Scope, type SecretRequest } from '@ops-console/shared';
import { z } from 'zod';
import { parseInput } from '../common/errors';
import { RequiresScope, TakesSecret } from '../remote/route-scope';
import { SetupToolsService } from './setup-tools.service';

const sessionParams = z.object({ id: z.string().min(1) });
const requestParams = z.object({ id: z.string().min(1), request_id: z.string().min(1) });

@RequiresScope(Scope.Sessions)
@Controller('sessions/:id/secret-requests')
export class SetupToolsController {
  constructor(@Inject(SetupToolsService) private readonly tools: SetupToolsService) {}

  /** The masked fields this Session's agent waits on, for a page that opens after one was asked. */
  @Get()
  list(@Param() params: unknown): { data: SecretRequest[] } {
    return { data: this.tools.pending(parseInput(sessionParams, params, 'params').id) };
  }

  /** The operator's answer. Nothing here logs or returns the value. */
  @Post(':request_id')
  @TakesSecret()
  @HttpCode(204)
  answer(@Param() params: unknown, @Body() body: unknown): void {
    const { id, request_id } = parseInput(requestParams, params, 'params');
    this.tools.answer(id, request_id, parseInput(answerSecretRequestSchema, body, 'body').value);
  }
}
