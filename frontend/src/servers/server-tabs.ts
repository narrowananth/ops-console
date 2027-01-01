/** The tabs of a Server's page, as `?tab=` names them. */
export type ServerTab = 'overview' | 'specification' | 'workloads' | 'databases' | 'updates' | 'terminal' | 'settings';

export type OpenTab = (tab: ServerTab) => void;
