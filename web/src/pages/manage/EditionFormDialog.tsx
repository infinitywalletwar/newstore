import { useId, type ReactNode } from 'react';
import { EDITION_FORMATS, MAX_EDITION_COPIES, type EditionFormat } from '../../api/models';
import { Button } from '../../ui/Button';
import { Dialog } from '../../ui/Dialog';
import { Field, Input, Select } from '../../ui/Field';
import { formatLabel } from '../../ui/format';
import { Notice } from '../../ui/Notice';
import type { useEditionDraft } from './edition-form';

export interface EditionFormDialogProps {
  title: string;
  description: ReactNode;
  /** The price and the copies as typed, and the message of each field. */
  form: ReturnType<typeof useEditionDraft>;
  /** The format's select, on create only: an edition's format cannot change (`UpdateEditionRequest` has none). */
  format?: { value: EditionFormat; onChange: (format: EditionFormat) => void };
  /** The failed write's message (`edition-error`), or null. */
  error: string | null;
  /** The write is on its way: Save is busy, nothing can be typed, the dialog cannot be dismissed. */
  busy: boolean;
  /** The edition moved on while the dialog was open: nothing can be saved any more, only Close is left. */
  frozen?: boolean;
  /** Save is enabled. A change form keeps it disabled until a value differs from the edition's. */
  canSave?: boolean;
  saveLabel: string;
  onSubmit: () => void;
  onClose: () => void;
  /** Where the focus goes after closing when the button that opened the dialog is gone (`Dialog`'s `fallbackFocus`). */
  fallbackFocus?: () => HTMLElement | null | undefined;
}

/**
 * The create and the change form of an edition, in a dialog. What to send and what an answer means is the caller's
 * (`CreateEditionDialog`, `ChangeEditionDialog`); this is how it looks and how it is used.
 */
export function EditionFormDialog({
  title,
  description,
  form,
  format,
  error,
  busy,
  frozen = false,
  canSave = true,
  saveLabel,
  onSubmit,
  onClose,
  fallbackFocus,
}: EditionFormDialogProps) {
  const formId = useId();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) {
          onClose();
        }
      }}
      title={title}
      description={description}
      fallbackFocus={fallbackFocus}
      footer={
        <>
          <Button
            variant={frozen ? 'secondary' : 'ghost'}
            data-testid="cancel-edition"
            disabled={busy}
            onClick={onClose}
          >
            {frozen ? 'Close' : 'Cancel'}
          </Button>
          {!frozen && (
            <Button
              type="submit"
              form={formId}
              variant="primary"
              data-testid="save-edition"
              disabled={!canSave}
              loading={busy}
            >
              {saveLabel}
            </Button>
          )}
        </>
      }
    >
      <form
        id={formId}
        data-testid="edition-form"
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
        className="flex flex-col gap-5"
      >
        {format && (
          <Field
            label="Format"
            hint="A DVD is delivered by courier; a digital copy is downloaded. It cannot change later."
            error={form.errors.format}
          >
            {(control) => (
              <Select
                {...control}
                data-testid="edition-format"
                value={format.value}
                disabled={busy}
                onChange={(event) => {
                  const chosen = EDITION_FORMATS.find((f) => f === event.target.value);
                  if (chosen) {
                    format.onChange(chosen);
                  }
                }}
              >
                {EDITION_FORMATS.map((f) => (
                  <option key={f} value={f}>
                    {formatLabel(f)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Price" hint="More than 0, with at most two decimals." error={form.errors.price}>
            {(control) => (
              <Input
                {...control}
                data-testid="edition-price-input"
                inputMode="decimal"
                autoComplete="off"
                placeholder="4.99"
                value={form.draft.price}
                onChange={(event) => form.change('price', event.target.value)}
                readOnly={busy}
                disabled={frozen}
              />
            )}
          </Field>
          <Field
            label="Copies"
            hint={`1 to ${MAX_EDITION_COPIES.toLocaleString('en-US')}, each with its own number.`}
            error={form.errors.copies}
          >
            {(control) => (
              <Input
                {...control}
                data-testid="edition-copies-input"
                inputMode="numeric"
                autoComplete="off"
                placeholder="100"
                value={form.draft.copies}
                onChange={(event) => form.change('copies', event.target.value)}
                readOnly={busy}
                disabled={frozen}
              />
            )}
          </Field>
        </div>
        {error && (
          <Notice tone="danger" data-testid="edition-error">
            {error}
          </Notice>
        )}
      </form>
    </Dialog>
  );
}
