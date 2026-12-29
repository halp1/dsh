// One inline text editor, shared by every "edit this field on the card" flow.
//
// The proxy editor and the alias editor differ only in their labels, value and
// save handler, so they share this instead of duplicating the input + save +
// cancel layout. Keeping it in its own module also keeps AccountsPanel under the
// file-size budget.
import { h } from '../react.ts';
import { Button } from '../ui/Button.ts';
import { Spinner } from '../ui/Spinner.ts';
import type { Translator } from '../hooks/useTranslation.ts';

export interface InlineEditorOptions {
  /** Stable key for the row, so the reconciler replaces rather than reuses it. */
  key: string;
  value: string;
  placeholder: string;
  ariaLabel: string;
  saveLabel: string;
  cancelLabel: string;
  /** Non-null while this editor's save is in flight (renders a spinner). */
  busy: boolean;
  onChange: (next: string) => void;
  onSave: () => void;
  onCancel: () => void;
}

export function renderInlineEditor(t: Translator, opts: InlineEditorOptions): unknown {
  return h('div', { key: opts.key, className: 'agy-inline', style: { marginTop: '12px' } },
    h('input', {
      className: 'agy-input',
      value: opts.value,
      placeholder: opts.placeholder,
      'aria-label': opts.ariaLabel,
      onChange: (e: { target: { value: string } }) => opts.onChange(e.target.value),
    }),
    h(Button, { variant: 'primary', disabled: opts.busy, onClick: opts.onSave }, opts.busy ? Spinner() : null, opts.saveLabel),
    h(Button, { onClick: opts.onCancel }, opts.cancelLabel),
  );
}
