import { useState } from 'react';
import { useTranslate } from './language.js';
import { Button, Input, SettingRow, Switch } from './settings-ui.js';
import { assigned, type Assignment, type ProfileProject } from './project-access.js';

export type Assignments = Record<string, Assignment>;
/** Projects where the open profile is connected, with the unsaved choices applied. */
export function connectedProjects(rows: ProfileProject[], changes: Assignments, all: boolean) {
  return rows.filter((row) =>
    assigned(row.mode, { all, selected: false, patch: { assignment: changes[row.projectId] ?? row.assignment } }),
  );
}
/** The profile side of project assignments. Nothing is saved here: the editor has one Save button. */
export function ProfileProjects({
  rows,
  changes,
  all,
  onAll,
  onChange,
  onConfigure,
}: {
  /** null while loading, undefined when the list could not be read. */
  rows: ProfileProject[] | null | undefined;
  changes: Assignments;
  all: boolean;
  onAll: (all: boolean) => void;
  onChange: (changes: Assignments) => void;
  onConfigure: (projectId: string) => void;
}) {
  const tr = useTranslate();
  const [query, setQuery] = useState('');
  const connected = new Set(connectedProjects(rows ?? [], changes, all).map((row) => row.projectId));
  const matches = [...(rows ?? [])]
    .sort((a, b) => a.name.localeCompare(b.name))
    .filter((row) => row.name.toLowerCase().includes(query.trim().toLowerCase()));
  function set(row: ProfileProject, value: Assignment) {
    const { [row.projectId]: _, ...rest } = changes;
    onChange(value === row.assignment ? rest : { ...rest, [row.projectId]: value });
  }
  return (
    <div className="space-y-3">
      <SettingRow
        title={tr('All projects')}
        description={tr('Connect by default in existing and future projects. Exceptions are set in the list below.')}
      >
        <Switch aria-label={tr('All projects')} checked={all} onCheckedChange={onAll} />
      </SettingRow>
      {rows === undefined ? (
        <p role="alert" className="text-xs text-destructive">
          {tr('Could not load projects. Close the profile and open it again.')}
        </p>
      ) : rows === null ? (
        <p role="status" className="text-xs text-muted-foreground">
          {tr('Loading…')}
        </p>
      ) : (
        <>
          <Input
            type="search"
            aria-label={tr('Search projects')}
            placeholder={tr('Search projects')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <div className="divide-y divide-border rounded-md border border-border">
            {matches.map((row) => {
              const own = (changes[row.projectId] ?? row.assignment) !== 'inherit';
              return (
                <div key={row.projectId} className="flex flex-wrap items-center gap-2 px-3 py-2">
                  <div className="min-w-0 flex-1 basis-40">
                    <p className="break-words text-sm">{row.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {row.open ? null : tr('Router is off in this project.') + ' '}
                      {row.ownModel ? tr('Own model') + ': ' + row.ownModel : null}
                    </p>
                  </div>
                  {own ? (
                    <Button
                      variant="ghost"
                      aria-label={tr('Follow the default in') + ' ' + row.name}
                      onClick={() => set(row, 'inherit')}
                    >
                      {tr('Reset')}
                    </Button>
                  ) : (
                    <span className="text-xs text-muted-foreground">{tr('By default')}</span>
                  )}
                  <Button
                    variant="ghost"
                    aria-label={tr('Set up in') + ' ' + row.name}
                    onClick={() => onConfigure(row.projectId)}
                  >
                    {tr('Set up')}
                  </Button>
                  <Switch
                    aria-label={tr('Connect to') + ' ' + row.name}
                    checked={connected.has(row.projectId)}
                    onCheckedChange={(on) => set(row, on ? 'on' : 'off')}
                  />
                </div>
              );
            })}
            {!matches.length ? <p className="p-3 text-xs">{tr('No matching projects')}</p> : null}
          </div>
        </>
      )}
    </div>
  );
}
