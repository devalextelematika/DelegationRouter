import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Button, Switch } from './settings-ui.js';

export type RowAction = { key: string; text: string; label?: string; danger?: boolean; run: () => void };
const WIDTH = 224;
const QUESTION_WIDTH = 264;
/** Marks the positioned block a row menu is placed in, so a scrolling table does not clip it. */
export const menuRoot = { 'data-menu-root': '' };
/** A small block beside its trigger. Closes on outside click, resize and row change, and takes the focus when opened. */
function useBeside(width: number, height: number, version: string, disabled: boolean) {
  const trigger = useRef<HTMLButtonElement>(null),
    panel = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top?: number; bottom?: number } | null>(null);
  useLayoutEffect(() => {
    if (!place) return;
    panel.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const close = () => setPlace(null);
    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !panel.current?.contains(event.target) &&
        !trigger.current?.contains(event.target)
      )
        close();
    };
    document.addEventListener('pointerdown', outside);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', outside);
      window.removeEventListener('resize', close);
    };
  }, [place]);
  useLayoutEffect(() => setPlace(null), [version, disabled]);
  function toggle() {
    const button = trigger.current!,
      anchor = button.getBoundingClientRect(),
      bounds = button.closest('[data-menu-root]')!.getBoundingClientRect(),
      above = anchor.top - bounds.top - height;
    setPlace((current) =>
      current
        ? null
        : {
            left: Math.max(0, Math.min(bounds.width, anchor.right - bounds.left) - width),
            ...(anchor.bottom + height > bounds.bottom && above >= 0
              ? { bottom: bounds.bottom - anchor.top + 4 }
              : { top: anchor.bottom - bounds.top + 4 }),
          },
    );
  }
  /** Closes and returns the focus to the trigger. */
  function dismiss() {
    trigger.current?.focus();
    setPlace(null);
  }
  return { trigger, panel, place, toggle, close: () => setPlace(null), dismiss };
}
/** A switch that changes only after a short question beside it. */
export function ConfirmSwitch({
  checked,
  label,
  title,
  text,
  confirm,
  cancel,
  disabled = false,
  version = '',
  onConfirm,
}: {
  checked: boolean;
  label: string;
  title: string;
  text: string;
  confirm: string;
  cancel: string;
  disabled?: boolean;
  version?: string;
  onConfirm: (checked: boolean) => void;
}) {
  const id = useId(),
    { trigger, panel, place, toggle, close, dismiss } = useBeside(QUESTION_WIDTH, 176, version, disabled);
  return (
    <>
      <Switch
        ref={trigger}
        checked={checked}
        disabled={disabled}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={!!place}
        onCheckedChange={toggle}
      />
      {place ? (
        <div
          ref={panel}
          role="dialog"
          aria-labelledby={id}
          aria-describedby={id + '-text'}
          style={{ ...place, width: QUESTION_WIDTH }}
          className="absolute z-30 space-y-2 rounded-md border border-border bg-background p-3 text-left text-xs leading-5 whitespace-normal text-foreground shadow-md"
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            dismiss();
          }}
          onBlur={(event) => {
            // Tab leads out of the question: it is closed instead of staying open behind.
            if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== trigger.current)
              close();
          }}
        >
          <p id={id} className="font-medium [overflow-wrap:anywhere]">
            {title}
          </p>
          <p id={id + '-text'} className="text-muted-foreground">
            {text}
          </p>
          <div className="flex gap-2">
            <Button
              variant="default"
              onClick={() => {
                dismiss();
                onConfirm(!checked);
              }}
            >
              {confirm}
            </Button>
            <Button variant="ghost" onClick={dismiss}>
              {cancel}
            </Button>
          </div>
        </div>
      ) : null}
    </>
  );
}
/** The "…" button of a table row and its menu. Closes on Escape, outside click, resize and row change. */
export function RowMenu({
  label,
  menuLabel,
  actions,
  disabled = false,
  version = '',
}: {
  label: string;
  menuLabel: string;
  actions: RowAction[];
  disabled?: boolean;
  version?: string;
}) {
  const id = useId(),
    { trigger, panel, place, toggle, dismiss } = useBeside(WIDTH, actions.length * 32 + 12, version, disabled);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        disabled={disabled}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={!!place}
        aria-controls={place ? id : undefined}
        onClick={toggle}
        className="inline-flex size-8 items-center justify-center rounded-md bg-transparent hover:bg-state-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
      >
        <svg
          viewBox="0 0 24 24"
          className="size-4"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          aria-hidden="true"
        >
          <circle cx="5" cy="12" r="1" />
          <circle cx="12" cy="12" r="1" />
          <circle cx="19" cy="12" r="1" />
        </svg>
      </button>
      {place ? (
        <div
          id={id}
          ref={panel}
          role="menu"
          aria-label={menuLabel}
          style={{ ...place, width: WIDTH }}
          className="absolute z-30 rounded-md border border-border bg-background p-1 text-left shadow-md"
          onKeyDown={(event) => {
            const buttons = Array.from(panel.current!.querySelectorAll<HTMLButtonElement>('button'));
            const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
            if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
              event.preventDefault();
              buttons[
                event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? buttons.length - 1
                    : (index + (event.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length
              ]?.focus();
            }
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              dismiss();
            }
            if (event.key === 'Tab') dismiss();
          }}
        >
          {actions.map((action) => (
            <Button
              key={action.key}
              role="menuitem"
              variant="ghost"
              className={`w-full justify-start bg-transparent ${action.danger ? 'text-destructive' : ''}`}
              aria-label={action.label}
              onClick={() => {
                dismiss();
                action.run();
              }}
            >
              {action.text}
            </Button>
          ))}
        </div>
      ) : null}
    </>
  );
}
