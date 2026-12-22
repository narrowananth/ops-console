import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import {
  ErrorCode,
  type OpenVsxThemeExtension,
  openVsxImportInputSchema,
  openVsxSearchQuerySchema,
  publishedThemeFileSchema,
  Scope,
  type ThemeFile,
  type ThemesState,
  themeDefaultsInputSchema,
  themeFileOf,
} from '@ops-console/shared';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { ApiError, parseInput } from '../common/errors';
import { serveFile } from '../common/serve-file';
import { RequiresScope } from '../remote/route-scope';
import { OpenVsx, OpenVsxError } from './open-vsx';
import { ThemesService } from './themes.service';

const idParams = z.object({ id: z.string().min(1).max(48) });

/** Open VSX answered badly or not at all: a 502 the browser shows as is. */
async function upstream<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof OpenVsxError) throw new ApiError(502, ErrorCode.UpstreamFailed, error.message);
    throw error;
  }
}

@RequiresScope(Scope.Settings)
@Controller('themes')
export class ThemesController {
  constructor(
    @Inject(ThemesService) private readonly themes: ThemesService,
    @Inject(OpenVsx) private readonly openVsx: OpenVsx,
  ) {}

  /** Every device draws the Published themes, so reading them needs only Read. */
  @RequiresScope(Scope.Read)
  @Get()
  async get(): Promise<{ data: ThemesState }> {
    return { data: await this.themes.state() };
  }

  @Put('defaults')
  async setDefaults(@Body() body: unknown): Promise<{ data: ThemesState }> {
    return { data: await this.themes.setDefaults(parseInput(themeDefaultsInputSchema, body, 'body')) };
  }

  @Delete('defaults')
  async clearDefaults(): Promise<{ data: ThemesState }> {
    return { data: await this.themes.clearDefaults() };
  }

  @Get('open-vsx')
  async search(@Query() query: unknown): Promise<{ data: OpenVsxThemeExtension[] }> {
    const { query: text, sort } = parseInput(openVsxSearchQuerySchema, query, 'query');
    return { data: await upstream(() => this.openVsx.search(text, sort)) };
  }

  /** Downloads the extension, checks it and converts its themes; the browser keeps the ones it imports. */
  @Post('open-vsx/imports')
  @HttpCode(200)
  async import(@Body() body: unknown): Promise<{ data: ThemeFile[] }> {
    const { id } = parseInput(openVsxImportInputSchema, body, 'body');
    return { data: (await upstream(() => this.openVsx.import(id))).map(themeFileOf) };
  }

  @Put(':id')
  async publish(@Param() params: unknown, @Body() body: unknown): Promise<{ data: ThemesState }> {
    const { id } = parseInput(idParams, params, 'params');
    return { data: await this.themes.publish(id, parseInput(publishedThemeFileSchema, body, 'body')) };
  }

  @Delete(':id')
  async unpublish(@Param() params: unknown): Promise<{ data: ThemesState }> {
    return { data: await this.themes.unpublish(parseInput(idParams, params, 'params').id) };
  }

  @RequiresScope(Scope.Read)
  @Get(':id/background')
  async background(@Param() params: unknown, @Req() request: Request, @Res() response: Response): Promise<void> {
    serveFile(request, response, await this.themes.background(parseInput(idParams, params, 'params').id));
  }

  /** The request body is the image: JPEG, PNG or WebP, up to 16 MB. */
  @Put(':id/background')
  async setBackground(@Param() params: unknown, @Req() request: Request): Promise<{ data: ThemesState }> {
    return { data: await this.themes.setBackground(parseInput(idParams, params, 'params').id, request) };
  }

  @Delete(':id/background')
  async removeBackground(@Param() params: unknown): Promise<{ data: ThemesState }> {
    return { data: await this.themes.removeBackground(parseInput(idParams, params, 'params').id) };
  }
}
