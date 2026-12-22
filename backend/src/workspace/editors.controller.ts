import { Controller, Get } from '@nestjs/common';
import { type Editors, Scope } from '@ops-console/shared';
import { RequiresScope } from '../remote/route-scope';
import { editorsAnswer } from './editors';

/** The editors on the daemon's machine, for the Open in picker and a file's Open with. */
@RequiresScope(Scope.Read)
@Controller('editors')
export class EditorsController {
  @Get()
  list(): { data: Editors } {
    return { data: editorsAnswer() };
  }
}
