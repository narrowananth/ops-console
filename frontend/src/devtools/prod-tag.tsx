import { PROD_TIP } from './fields';

/** The PROD tag of a Connection, wherever its name shows, or of a kube context with its own `title`. */
export const ProdTag = ({ title = PROD_TIP }: { title?: string }) => (
  <span title={title} className="rounded-full bg-accent-100 px-1.75 py-px text-xs font-semibold text-accent-700">
    PROD
  </span>
);
