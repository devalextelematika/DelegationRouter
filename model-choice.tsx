import { useEffect, useRef, useState } from 'react';
import { experimental_ProviderModelPicker as ProviderModelPicker } from '@get-bb/plugin-sdk/app';
import { useTranslate } from './language.js';
import { Button } from './settings-ui.js';
import type { Definition } from './unified-contracts.js';

type Selection = NonNullable<Definition['selection']>;
/**
 * BB's model list needs a starting value, so an empty choice first offers to fill one in and says so.
 * A chosen model is changed only in the list.
 */
export function ModelChoice({
  id,
  value,
  start,
  onChange,
  onClear,
}: {
  id?: string;
  value: Selection | null | undefined;
  /** Where the starting value comes from. `load` may ask BB and reports its own errors. */
  start: { text: string; hint: string; load: (use: (selection: Selection) => void) => void };
  onChange: (selection: Selection) => void;
  onClear: { text: string; run: () => void };
}) {
  const tr = useTranslate(),
    list = useRef<HTMLDivElement>(null);
  const [filled, setFilled] = useState('');
  useEffect(() => {
    if (filled) list.current?.querySelector('button')?.focus();
  }, [filled]);
  if (!value)
    return (
      <Button
        id={id}
        onClick={() =>
          start.load((selection) => {
            setFilled(JSON.stringify(selection));
            onChange(selection);
          })
        }
      >
        {start.text}
      </Button>
    );
  return (
    <div className="space-y-3">
      <div ref={list}>
        <ProviderModelPicker value={value} onChange={onChange} />
      </div>
      {filled && filled === JSON.stringify(value) ? (
        <p role="status" className="text-xs leading-5 text-muted-foreground">
          {tr(start.hint)}
        </p>
      ) : null}
      <Button
        onClick={() => {
          setFilled('');
          onClear.run();
        }}
      >
        {onClear.text}
      </Button>
    </div>
  );
}
