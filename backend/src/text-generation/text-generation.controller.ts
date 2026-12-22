import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put } from '@nestjs/common';
import {
  type CleanedTranscript,
  cleanTranscriptSchema,
  createTextGeneratorSchema,
  listTextGeneratorModelsSchema,
  putRepoTextGenerationSchema,
  type RepoTextGeneration,
  Scope,
  type TextGeneration,
  type TextGenerator,
  type TextGeneratorModels,
  updateTextGeneratorSchema,
} from '@ops-console/shared';
import { z } from 'zod';
import { parseInput } from '../common/errors';
import { RequiresScope, TakesSecret } from '../remote/route-scope';
import { TextGenerationService } from './text-generation.service';

const generatorParams = z.object({ id: z.string().min(1) });
const repoParams = z.object({ repo_id: z.string().min(1) });

/** Text generators. The choice and the writing style go through `PATCH /settings` key `text_generation`. */
@RequiresScope(Scope.Settings)
@Controller('text-generation')
export class TextGenerationController {
  constructor(@Inject(TextGenerationService) private readonly textGeneration: TextGenerationService) {}

  @Get()
  get(): { data: TextGeneration } {
    return { data: this.textGeneration.view() };
  }

  @Post('generators')
  @TakesSecret(['api_key'])
  async create(@Body() body: unknown): Promise<{ data: TextGenerator }> {
    return { data: await this.textGeneration.create(parseInput(createTextGeneratorSchema, body, 'body')) };
  }

  @Patch('generators/:id')
  @TakesSecret(['api_key'])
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

  /** A Repo's own settings; every field null when it inherits them all. */
  @Get('repos/:repo_id')
  repo(@Param() params: unknown): { data: RepoTextGeneration } {
    const { repo_id } = parseInput(repoParams, params, 'params');
    return { data: this.textGeneration.repo(repo_id) };
  }

  /** Replaces a Repo's own settings; a field left out or null inherits the console's. */
  @Put('repos/:repo_id')
  putRepo(@Param() params: unknown, @Body() body: unknown): { data: RepoTextGeneration } {
    const { repo_id } = parseInput(repoParams, params, 'params');
    return { data: this.textGeneration.putRepo(repo_id, parseInput(putRepoTextGenerationSchema, body, 'body')) };
  }

  /** Reset all: the Repo inherits every setting again. */
  @Delete('repos/:repo_id')
  @HttpCode(204)
  resetRepo(@Param() params: unknown): void {
    const { repo_id } = parseInput(repoParams, params, 'params');
    this.textGeneration.resetRepo(repo_id);
  }

  /** Tidies dictated text in a Session's composer: any Session's operator may, so it needs Sessions, not Settings. */
  @Post('transcript-cleanup')
  @RequiresScope(Scope.Sessions)
  @HttpCode(200)
  async cleanTranscript(@Body() body: unknown): Promise<{ data: CleanedTranscript }> {
    const input = parseInput(cleanTranscriptSchema, body, 'body');
    return { data: { text: await this.textGeneration.cleanTranscript(input) } };
  }

  /** The models a generator serves; with `test`, a tiny request proves the key, endpoint and model. */
  @Post('models')
  @TakesSecret(['api_key'])
  @HttpCode(200)
  async models(@Body() body: unknown): Promise<{ data: TextGeneratorModels }> {
    return { data: await this.textGeneration.listModels(parseInput(listTextGeneratorModelsSchema, body, 'body')) };
  }
}
