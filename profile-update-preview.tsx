import { useTranslate } from './language.js';
import { useId, useState } from 'react';
import { Button, Section, Badge } from './settings-ui.js';
import type { EditableField } from './unified-contracts.js';

export const profileFieldLabels: Record<EditableField, string> = {
  code: 'Profile code',
  name: 'Profile name',
  description: 'Description',
  managerInstructions: 'Manager instructions',
  workerInstructions: 'Worker instructions',
  expectedOutput: 'Expected output',
  selection: 'Worker model',
  maxConcurrentWorkers: 'Concurrent Workers',
};
export type UpdatePreview = {
  profileId: string;
  revision: number;
  version: number;
  token: string;
  whatsNew: string[];
  changes: {
    field: EditableField;
    base: unknown;
    current: unknown;
    available: unknown;
    status: 'same' | 'incoming' | 'local' | 'conflict';
  }[];
};
export function fieldValue(value: unknown): string {
  if (value === null || value === undefined) return 'Not configured';
  if (typeof value === 'object') return JSON.stringify(value, null, 2);
  return String(value) || '(empty)';
}
export function ProfileUpdatePreview({
  preview,
  name,
  busy,
  onApply,
  onClose,
  available,
}: {
  preview: UpdatePreview;
  name: string;
  busy: boolean;
  onApply: (fields: EditableField[]) => void;
  onClose: () => void;
  available: boolean;
}) {
  const tr = useTranslate();
  const [detail, setDetail] = useState(!available);
  const incoming = preview.changes.filter((c) => c.status === 'incoming');
  const protectedFields = preview.changes.filter((c) => c.status === 'conflict');
  const notes =
    preview.whatsNew.length && (incoming.length || protectedFields.some((c) => c.base !== null))
      ? preview.whatsNew
      : [...incoming, ...protectedFields].map((c) => tr(profileFieldLabels[c.field]));
  const id = useId();
  const [selected, setSelected] = useState<EditableField[]>(
    preview.changes.filter((change) => change.status === 'incoming').map((change) => change.field),
  );
  const [resolved, setResolved] = useState<EditableField[]>([]);
  const conflicts = preview.changes.filter(
    (change) => change.status === 'conflict' && !resolved.includes(change.field),
  );
  const changed = preview.changes.filter((change) => change.status !== 'same');
  const choose = (field: EditableField, vendor: boolean) => {
    setSelected((current) =>
      vendor ? [...new Set([...current, field])] : current.filter((value) => value !== field),
    );
  };
  if (!detail)
    return (
      <Section first title={tr('Update') + ' ' + name} description={tr('A new standard profile is available.')}>
        <div className="space-y-3 text-sm">
          <h4 className="font-medium">{tr("What's new")}</h4>
          <ul className="list-disc space-y-1 break-words pl-5">
            {notes.map((note, i) => (
              <li key={i}>{tr(note)}</li>
            ))}
          </ul>
          {incoming.length ? (
            <p>
              {tr('Will update:')} {incoming.map((c) => tr(profileFieldLabels[c.field])).join(', ')}.
            </p>
          ) : null}
          {protectedFields.length ? (
            <p>
              {tr('Your saved values will be kept for:')}{' '}
              {protectedFields.map((c) => tr(profileFieldLabels[c.field])).join(', ')}
              {tr('. Open View changes to use the new values.')}
            </p>
          ) : null}
          {!incoming.length ? (
            <p>{tr('Accepting this version will keep all your current values and clear the notification.')}</p>
          ) : null}
          <p className="text-xs leading-5 text-muted-foreground">
            {tr(
              'Your edits, model, limits and project settings are preserved. Later keeps this update available.',
            )}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="default" disabled={busy} onClick={() => onApply(incoming.map((c) => c.field))}>
              {incoming.length ? tr('Update profile') : tr('Keep my values')}
            </Button>
            <Button disabled={busy} onClick={() => setDetail(true)}>
              {tr('View changes')}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={onClose}>
              {tr('Later')}
            </Button>
          </div>
        </div>
      </Section>
    );
  return (
    <Section
      first
      title={tr('Compare changes') + ' · ' + name}
      description={tr(
        'Only selected text fields will change. Models, limits and project settings stay unchanged.',
      )}
    >
      <fieldset disabled={busy} className="min-w-0 space-y-5 border-0 p-0">
        <legend className="sr-only">{tr('Supplier update comparison')}</legend>
        {changed.length ? (
          changed.map((change) => (
            <section key={change.field} className="min-w-0 space-y-3 border-b border-border pb-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-sm font-medium">{tr(profileFieldLabels[change.field])}</h4>
                <Badge>
                  {change.status === 'conflict'
                    ? tr('Choose a version')
                    : change.status === 'incoming'
                      ? tr('Supplier changed')
                      : tr('Changed by you')}
                </Badge>
              </div>
              <div className="grid min-w-0 gap-3 md:grid-cols-3">
                {(
                  [
                    [tr('Original supplier version'), change.base],
                    [tr('Your saved version'), change.current],
                    [tr('New supplier version'), change.available],
                  ] as const
                ).map(([label, value]) => (
                  <div key={label} className="min-w-0 space-y-2">
                    <p className="text-xs font-medium">{tr(label)}</p>
                    <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/40 p-3 text-xs leading-5">
                      {fieldValue(value)}
                    </pre>
                  </div>
                ))}
              </div>
              {change.status === 'conflict' ? (
                <div className="space-y-2">
                  <label htmlFor={`${id}-${change.field}`} className="block text-xs font-medium">
                    {tr('Resolve')} {tr(profileFieldLabels[change.field])}
                  </label>
                  <select
                    id={`${id}-${change.field}`}
                    className="w-full rounded-md border border-input bg-background p-2 text-sm"
                    value={
                      !resolved.includes(change.field) ? '' : selected.includes(change.field) ? 'vendor' : 'local'
                    }
                    onChange={(event) => {
                      if (event.target.value) {
                        setResolved((current) => [...new Set([...current, change.field])]);
                        choose(change.field, event.target.value === 'vendor');
                      }
                    }}
                  >
                    <option value="">{tr('Choose before applying')}</option>
                    <option value="local">{tr('Keep my saved value')}</option>
                    <option value="vendor">{tr('Use supplier value')}</option>
                  </select>
                </div>
              ) : (
                <label className="flex items-start gap-2 text-xs leading-5">
                  <input
                    type="checkbox"
                    checked={selected.includes(change.field)}
                    onChange={(event) => choose(change.field, event.target.checked)}
                  />
                  {tr('Use supplier value for')} {tr(profileFieldLabels[change.field]).toLowerCase()}
                </label>
              )}
            </section>
          ))
        ) : (
          <p className="text-sm text-muted-foreground">
            {tr('The supplier definition and your saved definition match.')}
          </p>
        )}
        <details className="min-w-0 space-y-3">
          <summary className="cursor-pointer text-sm font-medium">{tr('Review resulting profile')}</summary>
          <dl className="space-y-3">
            {preview.changes.map((change) => (
              <div key={change.field} className="min-w-0 space-y-1">
                <dt className="text-xs font-medium">{tr(profileFieldLabels[change.field])}</dt>
                <dd className="whitespace-pre-wrap break-words text-xs leading-5 text-muted-foreground">
                  {fieldValue(selected.includes(change.field) ? change.available : change.current)}
                </dd>
              </div>
            ))}
          </dl>
        </details>
        {conflicts.length ? (
          <p role="status" className="text-xs text-muted-foreground">
            {tr('Conflicts')}: {conflicts.length}
          </p>
        ) : null}
        <p className="text-xs leading-5 text-muted-foreground">
          {tr('Apply to accept the selected fields and keep your other values.')}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button variant="default" disabled={conflicts.length > 0} onClick={() => onApply(selected)}>
            {tr('Apply selected changes')}
          </Button>
          <Button variant="ghost" onClick={onClose}>
            {tr(available ? 'Later' : 'Close comparison')}
          </Button>
        </div>
      </fieldset>
    </Section>
  );
}
