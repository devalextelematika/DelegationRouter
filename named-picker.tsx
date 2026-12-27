import { useTranslate } from './language.js';
import { useEffect, useId, useState } from 'react';
import { useRpc } from '@get-bb/plugin-sdk/app';
import type { rpcContract } from './server.js';
import { Button, Input } from './settings-ui.js';
type Item = { id: string; name: string; projectId?: string };
export function NamedPicker({
  kind,
  ids,
  onChange,
  projectId,
}: {
  kind: 'projects' | 'threads';
  ids: string[];
  onChange: (ids: string[]) => void;
  projectId?: string;
}) {
  const tr = useTranslate();
  const rpc = useRpc<typeof rpcContract>();
  const inputId = useId();
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Item[]>([]);
  const [selected, setSelected] = useState<Item[]>([]);
  const [error, setError] = useState('');
  const [selectionError, setSelectionError] = useState('');
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let live = true;
    setLoading(true);
    setError('');
    const timer = setTimeout(() => {
      const work =
        kind === 'projects'
          ? rpc.call('projects.search', { query })
          : rpc.call('threads.search', { query, ...(projectId ? { projectId } : {}) });
      work
        .then((items) => {
          if (live) setFound(items);
        })
        .catch(() => {
          if (live) {
            setError(tr('Search is unavailable. Try another search or reopen settings.'));
            setFound([]);
          }
        })
        .finally(() => {
          if (live) setLoading(false);
        });
    }, 200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [rpc, kind, query, projectId]);
  useEffect(() => {
    let live = true;
    setSelectionError('');
    if (!ids.length) {
      setSelected([]);
      return;
    }
    const work =
      kind === 'projects'
        ? rpc.call('projects.search', { query: '', ids })
        : rpc.call('threads.search', { query: '', ids, ...(projectId ? { projectId } : {}) });
    work
      .then((items) => {
        if (live) setSelected(items);
      })
      .catch(() => {
        if (live) {
          setSelected([]);
          setSelectionError(
            tr('Cannot load selected names. Your selection is retained; reopen settings to retry.'),
          );
        }
      });
    return () => {
      live = false;
    };
  }, [rpc, kind, ids.join('|'), projectId]);
  return (
    <div className="space-y-3">
      <label htmlFor={inputId} className="block text-xs font-medium">
        {kind === 'projects' ? tr('Search existing projects') : tr('Search threads by title')}
      </label>
      <Input
        id={inputId}
        type="search"
        value={query}
        placeholder={kind === 'projects' ? tr('Project name...') : tr('Thread title...')}
        onChange={(e) => setQuery(e.target.value)}
      />
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {tr(error)}
        </p>
      ) : null}
      {selectionError ? (
        <p role="alert" className="text-xs text-destructive">
          {tr(selectionError)}
        </p>
      ) : null}
      <div
        className="max-h-52 overflow-y-auto rounded-md border border-border"
        aria-label={kind === 'projects' ? tr('Project search results') : tr('Thread search results')}
      >
        {loading ? (
          <p className="p-3 text-xs text-muted-foreground">{tr('Searching...')}</p>
        ) : found.length ? (
          found.map((item) => (
            <div
              key={item.id}
              className="flex min-w-0 items-center justify-between gap-3 border-b border-border px-3 py-2 last:border-0"
            >
              <span className="min-w-0 break-words text-xs">{item.name}</span>
              <Button
                disabled={ids.includes(item.id)}
                aria-label={`${tr('Add')} ${item.name}`}
                onClick={() => onChange([...ids, item.id])}
              >
                {ids.includes(item.id) ? tr('Added') : tr('Add')}
              </Button>
            </div>
          ))
        ) : (
          <p className="p-3 text-xs text-muted-foreground">
            {tr(kind === 'projects' ? tr('No matching projects.') : tr('No matching threads.'))}
          </p>
        )}
      </div>
      {kind === 'threads' ? (
        <div className="space-y-2" aria-label={tr('Selected Manager threads')}>
          {ids.length ? (
            ids.map((id) => (
              <div
                key={id}
                className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2"
              >
                <span title={id} className="min-w-0 break-words text-xs">
                  {selected.find((item) => item.id === id)?.name ?? tr('Thread unavailable or loading')}
                </span>
                <Button
                  variant="ghost"
                  aria-label={`${tr('Remove')} ${selected.find((item) => item.id === id)?.name ?? id}`}
                  onClick={() => onChange(ids.filter((item) => item !== id))}
                >
                  {tr('Remove')}
                </Button>
              </div>
            ))
          ) : (
            <p className="text-xs text-muted-foreground">
              {tr('No threads selected. Advanced mode will deny delegation until you add a root thread.')}
            </p>
          )}
        </div>
      ) : null}
    </div>
  );
}
