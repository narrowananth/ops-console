import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post } from '@nestjs/common';
import {
  createTextGeneratorSchema,
  listTextGeneratorModelsSchema,
  type TextGeneration,
  type TextGenerator,
  type TextGeneratorModels,
  updateTextGeneratorSchema,
} from '@ops-console/shared';
import { z } from 'zod';
import { parseInput } from '../common/errors';
import { TextGenerationService } from './text-generation.service';

const generatorParams = z.object({ id: z.string().min(1) });

/** Text generators. The choice and the writing style go through `PATCH /settings` key `text_generation`. */
@Controller('text-generation')
export class TextGenerationController {
  constructor(@Inject(TextGenerationService) private readonly textGeneration: TextGenerationService) {}

  @Get()
  get(): { data: TextGeneration } {
    return { data: this.textGeneration.view() };
  }

  @Post('generators')
  async create(@Body() body: unknown): Promise<{ data: TextGenerator }> {
    return { data: await this.textGeneration.create(parseInput(createTextGeneratorSchema, body, 'body')) };
  }

  @Patch('generators/:id')
  async update(@Param() params: unknown, @Body() body: unknown): Promise<{ data: TextGenerator }> {
    const { id } = parseInput(generatorParams, params, 'params');
    return { data: await this.textGeneration.update(id, parseInput(updateTextGeneratorSchema, body, 'body')) };
  }

  @Delete('generators/:id')
  @HttpCode(204)
  async remove(@Param() params: unknown): Promise<void> {
    const { id } = parseInput(generatorParams, params, 'params');
    await this.textGeneration.remove(id);
  }

  /** The models a generator serves; with `test`, a tiny request proves the key, endpoint and model. */
  @Post('models')
  @HttpCode(200)
  async models(@Body() body: unknown): Promise<{ data: TextGeneratorModels }> {
    return { data: await this.textGeneration.listModels(parseInput(listTextGeneratorModelsSchema, body, 'body')) };
  }
}
