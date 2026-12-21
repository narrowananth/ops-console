import { isCloneFolderName, parseCloneAddress } from '@ops-console/shared';
import { useState } from 'react';
import { BranchIcon, FolderIcon, LinkIcon, PlusIcon } from '../components/ui/icons';
import { isMacPlatform } from '../keybindings/match';
import { useBrowseFolders, useNewRepo } from '../lib/palette-queries';
import { useCloneFolder, useCloneRepo, useImportRepo } from '../lib/queries';
import type { PaletteAction, PaletteFlow, PaletteGroup } from './palette-logic';
import { showPaletteNotice } from './palette-notice';
import { closePalette } from './palette-store';

/** What a typed submenu shows: its rows, the input's hint, and what Mod+Enter and Tab do. */
export type FlowView = {
  groups: PaletteGroup[];
  placeholder: string;
  /** Mod+Enter: adds the folder typed, whatever row is highlighted. */
  submit: (() => void) | null;
  /** Tab: the query that completes the highlighted folder, or the typed name as far as the folders agree. */
  complete: ((highlighted: string | null) => string | null) | null;
};

const EMPTY: FlowView = { groups: [], placeholder: 'Search…', submit: null, complete: null };

const note = (value: string, title: string, description?: string): PaletteAction => ({
  kind: 'action',
  value,
  title,
  ...(description === undefined ? {} : { description }),
  descriptionBelow: true,
  searchTerms: [],
  disabled: true,
  run: () => {},
});

/** A typed path as the folder to list and the start of a name inside it: `~/code/or` is `~/code/` and `or`. */
export function splitBrowsePath(query: string): { dir: string | null; filter: string } {
  const cut = Math.max(query.lastIndexOf('/'), query.lastIndexOf('\\'));
  if (cut < 0) return { dir: null, filter: query };
  const dir = query.slice(0, cut + 1);
  return { dir: /^(~|\/|[A-Za-z]:|\\\\)/.test(dir) ? dir : null, filter: query.slice(cut + 1) };
}

/** The longest start every name shares, any case, as the first name spells it. */
export function commonStart(names: readonly string[]): string {
  const [first, ...rest] = names;
  if (first === undefined) return '';
  let length = first.length;
  for (const name of rest) {
    let at = 0;
    while (at < length && at < name.length && name[at]?.toLowerCase() === first[at]?.toLowerCase()) at++;
    length = at;
  }
  return first.slice(0, length);
}

/**
 * Add Repo's typed submenus, after t3code's Add project flow. Local folder lists the folders of the path typed: Enter
 * on a folder goes into it, Tab completes, and Add (or Mod+Enter) imports the folder typed. Git URL clones the address
 * typed into the clone folder. New Repo makes a repository of the name typed, and can publish it to GitHub.
 */
export function useRepoFlow(flow: PaletteFlow | null, query: string, setQuery: (query: string) => void): FlowView {
  const cloneFolder = useCloneFolder();
  const importRepo = useImportRepo();
  const clone = useCloneRepo();
  const newRepo = useNewRepo();
  const [publish, setPublish] = useState(false);
  const browsing = flow === 'browse';
  const { dir, filter } = splitBrowsePath(query);
  const listing = useBrowseFolders(browsing ? dir : null);

  if (flow === null) return EMPTY;

  if (flow === 'browse') {
    const typed = query.trim().replace(/[/\\]+$/, '');
    const addTyped = () => {
      if (typed === '' || importRepo.isPending) return;
      importRepo.mutate([typed], {
        onSuccess: (done) => {
          const failed = done.failed[0];
          if (failed) {
            showPaletteNotice(`${failed.path}: ${failed.message}`, true);
            return;
          }
          if (done.imported.length > 0) {
            closePalette();
            showPaletteNotice(`Added ${done.imported.map((repo) => repo.name).join(', ')}`);
          }
        },
        onError: (error) => showPaletteNotice(error.message, true),
      });
    };
    const folded = filter.toLowerCase();
    const listed = listing.data?.entries.filter((entry) => entry.name.toLowerCase().startsWith(folded)) ?? [];
    const rows: PaletteAction[] = [];
    if (importRepo.isPending) rows.push(note('browse:pending', `Adding ${typed}…`));
    else if (typed !== '' && dir !== null) {
      rows.push({
        kind: 'action',
        value: 'browse:add',
        title: `Add ${typed}`,
        description: 'A folder of repositories adds each one',
        descriptionBelow: true,
        searchTerms: [],
        icon: <PlusIcon />,
        keepOpen: true,
        keyHint: isMacPlatform() ? '⌘↵' : 'Ctrl+Enter',
        run: addTyped,
      });
    }
    if (dir === null) rows.push(note('browse:hint', 'Type a folder from / or ~'));
    else if (listing.isError) rows.push(note('browse:error', listing.error.message));
    else {
      if (listing.data?.parent && filter === '') {
        const parent = listing.data.parent;
        rows.push({
          kind: 'action',
          value: 'browse:up',
          title: '..',
          description: 'The folder above',
          searchTerms: [],
          icon: <FolderIcon />,
          keepOpen: true,
          run: () => setQuery(`${parent.replace(/[/\\]+$/, '')}/`),
        });
      }
      for (const entry of listed) {
        rows.push({
          kind: 'action',
          value: `browse:${entry.path}`,
          title: entry.name,
          description: entry.repo ? 'Git repository' : undefined,
          searchTerms: [],
          icon: entry.repo ? <BranchIcon /> : <FolderIcon />,
          keepOpen: true,
          run: () => setQuery(`${dir}${entry.name}/`),
        });
      }
      if (listing.data && listed.length === 0) rows.push(note('browse:none', 'No folder here starts that way'));
    }
    return {
      groups: [{ value: 'browse', label: listing.data?.path ?? 'Local folder', items: rows }],
      placeholder: 'A folder: ~/code/orders',
      submit: addTyped,
      complete: (highlighted) => {
        if (dir === null) return null;
        const entry = listed.find((one) => `browse:${one.path}` === highlighted);
        if (entry) return `${dir}${entry.name}/`;
        if (listed.length === 1 && listed[0]) return `${dir}${listed[0].name}/`;
        const start = commonStart(listed.map((one) => one.name));
        return start.length > filter.length ? `${dir}${start}` : null;
      },
    };
  }

  if (flow === 'clone') {
    const address = parseCloneAddress(query);
    let row: PaletteAction;
    if (clone.isPending) row = note('clone:pending', 'Cloning…', 'Runs git clone with your own login');
    else if (cloneFolder === null) row = note('clone:folder', 'Choose a clone folder on the Repos page first');
    else if (query.trim() === '') row = note('clone:hint', 'Paste an address: https://github.com/acme/orders or git@…');
    else if (!address.ok) row = note('clone:invalid', address.reason);
    else {
      const { url, name } = address;
      row = {
        kind: 'action',
        value: 'clone:go',
        title: `Clone ${name}`,
        description: `Into ${cloneFolder.replace(/[/\\]+$/, '')}/${name}`,
        descriptionBelow: true,
        searchTerms: [],
        icon: <LinkIcon />,
        keepOpen: true,
        run: () =>
          clone.mutate(
            { url },
            {
              onSuccess: (repo) => {
                closePalette();
                showPaletteNotice(`Added ${repo.name}`);
              },
              onError: (error) => showPaletteNotice(error.message, true),
            },
          ),
      };
    }
    return {
      groups: [{ value: 'clone', label: 'Git URL', items: [row] }],
      placeholder: 'https://github.com/acme/orders',
      submit: null,
      complete: null,
    };
  }

  const name = query.trim();
  const valid = isCloneFolderName(name);
  const create: PaletteAction = newRepo.isPending
    ? note('new-repo:pending', `Making ${name}…`)
    : cloneFolder === null
      ? note('new-repo:folder', 'Choose a clone folder on the Repos page first')
      : name === ''
        ? note('new-repo:hint', 'Type the new Repo’s name')
        : !valid
          ? note('new-repo:invalid', 'A name takes letters, digits, dots, dashes and underscores')
          : {
              kind: 'action',
              value: 'new-repo:create',
              title: `Create ${name}`,
              description: `${cloneFolder.replace(/[/\\]+$/, '')}/${name}, with a README and a first commit`,
              descriptionBelow: true,
              searchTerms: [],
              icon: <PlusIcon />,
              keepOpen: true,
              run: () =>
                newRepo.mutate(
                  { name, publish },
                  {
                    onSuccess: (done) => {
                      closePalette();
                      if (done.publish_error) showPaletteNotice(`Made ${done.repo.name}. ${done.publish_error}`, true);
                      else showPaletteNotice(`Made ${done.repo.name}`);
                    },
                    onError: (error) => showPaletteNotice(error.message, true),
                  },
                ),
            };
  const publishRow: PaletteAction = {
    kind: 'action',
    value: 'new-repo:publish',
    title: 'Publish to GitHub as a private repository',
    description: 'Through your gh login',
    searchTerms: [],
    checked: publish,
    trailing: publish ? 'On' : 'Off',
    keepOpen: true,
    run: () => setPublish((now) => !now),
  };
  return {
    groups: [{ value: 'new-repo', label: 'New Repo', items: [create, publishRow] }],
    placeholder: 'Repo name',
    submit: null,
    complete: null,
  };
}
