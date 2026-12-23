import { Controller, Get } from '@nestjs/common';
import { type Editors } from '@ops-console/shared';
import { editorsAnswer } from './editors';

/** The editors on the daemon's machine, for the Open in picker and a file's Open with. */
@Controller('editors')
export class EditorsController {
  @Get()
  list(): { data: Editors } {
    return { data: editorsAnswer() };
  }
}
