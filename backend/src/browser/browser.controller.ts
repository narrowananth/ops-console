import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import {
  type BrowserProfile,
  type BrowserState,
  type CookieSource,
  chooseFilesBodySchema,
  createBrowserProfileBodySchema,
  createTabBodySchema,
  ErrorCode,
  type FindResult,
  findBodySchema,
  importCookiesBodySchema,
  type OutputFile,
  patchTabBodySchema,
  renameBrowserProfileBodySchema,
  Scope,
  type StagedFile,
  sessionProfileBodySchema,
  type Tab,
} from '@ops-console/shared';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { ApiError, parseInput } from '../common/errors';
import { RequiresScope } from '../remote/route-scope';
import { BrowserService } from './browser.service';

const sessionParams = z.object({ id: z.string().min(1) });
const tabParams = z.object({ tabId: z.string().min(1) });
const profileParams = z.object({ profileId: z.string().min(1) });
/** An annotated screenshot the panel sends to keep. */
const MAX_SCREENSHOT_BYTES = 20_000_000;

/** The request's body as bytes, up to `limit`. */
async function readBody(request: Request, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new ApiError(413, ErrorCode.ValidationFailed, 'The picture is too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

@RequiresScope(Scope.Terminal)
@Controller()
export class BrowserController {
  constructor(@Inject(BrowserService) private readonly browser: BrowserService) {}

  @Get('sessions/:id/browser')
  state(@Param() params: unknown): { data: BrowserState } {
    const { id } = parseInput(sessionParams, params, 'params');
    return { data: this.browser.state(id) };
  }

  @Post('sessions/:id/browser/tabs')
  async openTab(@Param() params: unknown, @Body() body: unknown): Promise<{ data: Tab }> {
    const { id } = parseInput(sessionParams, params, 'params');
    const { url } = parseInput(createTabBodySchema, body ?? {}, 'body');
    return { data: (await this.browser.openAddress(id, url)).snapshot() };
  }

  @Patch('browser/tabs/:tabId')
  async patchTab(@Param() params: unknown, @Body() body: unknown): Promise<{ data: Tab }> {
    const { tabId } = parseInput(tabParams, params, 'params');
    return { data: (await this.browser.patch(tabId, parseInput(patchTabBodySchema, body, 'body'))).snapshot() };
  }

  /** Keeps one file for the page's open file picker; the body is the file, `name` the operator's file name. */
  @Post('browser/tabs/:tabId/files')
  @HttpCode(201)
  async stageFile(
    @Param() params: unknown,
    @Query() query: unknown,
    @Req() request: Request,
  ): Promise<{ data: StagedFile }> {
    const { tabId } = parseInput(tabParams, params, 'params');
    const { name } = parseInput(z.object({ name: z.string().min(1).max(255) }), query, 'query');
    return { data: await this.browser.stageFile(tabId, name, request) };
  }

  /** Hands the staged files to the page's file picker; no ids cancels it. */
  @Post('browser/tabs/:tabId/files/choose')
  @HttpCode(204)
  async chooseFiles(@Param() params: unknown, @Body() body: unknown): Promise<void> {
    const { tabId } = parseInput(tabParams, params, 'params');
    await this.browser.chooseFiles(tabId, parseInput(chooseFilesBodySchema, body, 'body').ids);
  }

  @Delete('browser/tabs/:tabId')
  @HttpCode(204)
  async closeTab(@Param() params: unknown): Promise<void> {
    await this.browser.close(parseInput(tabParams, params, 'params').tabId);
  }

  @Post('browser/tabs/:tabId/external')
  @HttpCode(204)
  async openExternal(@Param() params: unknown): Promise<void> {
    await this.browser.openExternal(parseInput(tabParams, params, 'params').tabId);
  }

  @Post('sessions/:id/browser/clear')
  @HttpCode(204)
  async clear(@Param() params: unknown): Promise<void> {
    await this.browser.clear(parseInput(sessionParams, params, 'params').id);
  }

  /** Finds text in the page; the marks stay until `DELETE`. */
  @Post('browser/tabs/:tabId/find')
  @HttpCode(200)
  async find(@Param() params: unknown, @Body() body: unknown): Promise<{ data: FindResult }> {
    const { tabId } = parseInput(tabParams, params, 'params');
    return { data: await this.browser.find(tabId, parseInput(findBodySchema, body, 'body')) };
  }

  @Delete('browser/tabs/:tabId/find')
  @HttpCode(204)
  async endFind(@Param() params: unknown): Promise<void> {
    await this.browser.find(parseInput(tabParams, params, 'params').tabId, null);
  }

  /** The page as a JPEG, for the operator to mark up. */
  @Get('browser/tabs/:tabId/screenshot')
  async screenshot(@Param() params: unknown, @Res() response: Response): Promise<void> {
    const bytes = await this.browser.screenshot(parseInput(tabParams, params, 'params').tabId);
    response.setHeader('Cache-Control', 'no-store');
    response.type('image/jpeg').send(bytes);
  }

  /** Keeps a screenshot in the Session's Output files: a PNG body as given (the operator's marked-up one), else the page now. */
  @Post('browser/tabs/:tabId/screenshots')
  @HttpCode(201)
  async saveScreenshot(@Param() params: unknown, @Req() request: Request): Promise<{ data: OutputFile }> {
    const { tabId } = parseInput(tabParams, params, 'params');
    const png = request.headers['content-type'] === 'image/png';
    const bytes = png ? await readBody(request, MAX_SCREENSHOT_BYTES) : null;
    return { data: await this.browser.saveScreenshot(tabId, bytes ? { bytes, type: 'png' } : undefined) };
  }

  @Post('browser/tabs/:tabId/recording')
  @HttpCode(204)
  async startRecording(@Param() params: unknown): Promise<void> {
    await this.browser.startRecording(parseInput(tabParams, params, 'params').tabId);
  }

  /** Ends the recording; the video is kept in the Session's Output files. */
  @Delete('browser/tabs/:tabId/recording')
  async stopRecording(@Param() params: unknown): Promise<{ data: OutputFile }> {
    return { data: await this.browser.stopRecording(parseInput(tabParams, params, 'params').tabId) };
  }

  // Cookie profiles

  /** Moves the Session to another cookie jar: its Chrome closes, and the next tab opens on the new one. */
  @Put('sessions/:id/browser/profile')
  @HttpCode(204)
  async chooseProfile(@Param() params: unknown, @Body() body: unknown): Promise<void> {
    const { id } = parseInput(sessionParams, params, 'params');
    await this.browser.chooseProfile(id, parseInput(sessionProfileBodySchema, body, 'body').profile);
  }

  @Get('browser/profiles')
  async profiles(): Promise<{ data: BrowserProfile[] }> {
    return { data: await this.browser.listProfiles() };
  }

  @Post('browser/profiles')
  @HttpCode(201)
  async createProfile(@Body() body: unknown): Promise<{ data: BrowserProfile }> {
    return { data: await this.browser.profiles.create(parseInput(createBrowserProfileBodySchema, body, 'body').name) };
  }

  @Patch('browser/profiles/:profileId')
  @HttpCode(204)
  renameProfile(@Param() params: unknown, @Body() body: unknown): void {
    const { profileId } = parseInput(profileParams, params, 'params');
    this.browser.profiles.rename(profileId, parseInput(renameBrowserProfileBodySchema, body, 'body').name);
  }

  @Delete('browser/profiles/:profileId')
  @HttpCode(204)
  async removeProfile(@Param() params: unknown): Promise<void> {
    await this.browser.removeProfile(parseInput(profileParams, params, 'params').profileId);
  }

  /** Empties the profile's cookie jar. */
  @Post('browser/profiles/:profileId/clear')
  @HttpCode(204)
  async clearProfile(@Param() params: unknown): Promise<void> {
    await this.browser.clearProfile(parseInput(profileParams, params, 'params').profileId);
  }

  /** The browsers on this machine whose cookies can be imported. */
  @Get('browser/cookie-sources')
  async cookieSources(): Promise<{ data: CookieSource[] }> {
    return { data: await this.browser.cookieSources() };
  }

  @Post('browser/profiles/:profileId/import')
  @HttpCode(200)
  async importCookies(@Param() params: unknown, @Body() body: unknown): Promise<{ data: { imported: number } }> {
    const { profileId } = parseInput(profileParams, params, 'params');
    return { data: await this.browser.importCookies(profileId, parseInput(importCookiesBodySchema, body, 'body')) };
  }
}
