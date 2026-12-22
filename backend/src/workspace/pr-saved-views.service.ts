import { Inject, Injectable } from '@nestjs/common';
import { ErrorCode, type PrListFilters, type PullRequestView, prListFiltersSchema } from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { ApiError } from '../common/errors';
import { prSavedViews } from '../db/schema';
import { STORE, type Store } from '../db/store';

/** At most this many saved views; the Pull requests page shows each as a tab. */
const MAX_VIEWS = 30;

/** The Pull requests page's saved views: a name and the list filters it puts back. */
@Injectable()
export class PrSavedViewsService {
  constructor(@Inject(STORE) private readonly store: Store) {}

  list(): PullRequestView[] {
    return this.store.db
      .select()
      .from(prSavedViews)
      .all()
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .map(view);
  }

  create(name: string, filters: PrListFilters): PullRequestView {
    const all = this.list();
    if (all.length >= MAX_VIEWS) throw new ApiError(409, ErrorCode.InvalidState, `At most ${MAX_VIEWS} saved views`);
    if (all.some((one) => one.name.toLowerCase() === name.toLowerCase())) {
      throw new ApiError(409, ErrorCode.Duplicate, `A view named ${name} is already saved`);
    }
    const id = crypto.randomUUID();
    this.store.write((tx) => {
      tx.insert(prSavedViews)
        .values({ id, name, filters: JSON.stringify(filters) })
        .run();
    });
    return this.get(id);
  }

  remove(id: string): void {
    this.get(id);
    this.store.write((tx) => {
      tx.delete(prSavedViews).where(eq(prSavedViews.id, id)).run();
    });
  }

  private get(id: string): PullRequestView {
    const row = this.store.db.select().from(prSavedViews).where(eq(prSavedViews.id, id)).get();
    if (!row) throw new ApiError(404, ErrorCode.NotFound, 'no such saved view');
    return view(row);
  }
}

function view(row: typeof prSavedViews.$inferSelect): PullRequestView {
  // A view saved by an older build reads with today's defaults for the filters it lacks.
  const parsed = prListFiltersSchema.safeParse(JSON.parse(row.filters));
  return {
    id: row.id,
    name: row.name,
    filters: parsed.success ? parsed.data : prListFiltersSchema.parse({}),
    created_at: row.createdAt,
  };
}
