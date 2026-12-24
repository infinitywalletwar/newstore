import { useState } from 'react';
import { fieldErrors } from '../../api/problem';
import { MAX_EDITION_COPIES, MAX_EDITION_PRICE } from '../../api/models';
import { formatPrice } from '../../ui/format';

/** A field's text read as a number, or what is wrong with it in the creator's words. */
export type Reading = { ok: true; value: number } | { ok: false; error: string };

/** The fields a validation problem can name that the form shows (`EditionEndpoints.cs` `Validate`). */
export type EditionField = 'format' | 'price' | 'copies';
export type FieldMessages = Partial<Record<EditionField, string>>;

const COPIES_RULE = `Copies must be a whole number from 1 to ${MAX_EDITION_COPIES.toLocaleString('en-US')}.`;

/**
 * A price as Inventory accepts it (design note, "The form mirrors the service"): more than 0, at most two decimals and
 * at most 99,999,999.99, the most its `numeric(10,2)` column holds. An edition is never free, because Payments refuses
 * an amount of 0. Inventory refuses each with a 400 at `price` (`ValidatePrice`); the form says it first, in the
 * creator's words.
 */
export function readPrice(text: string): Reading {
  const value = text.trim();
  if (value === '') {
    return { ok: false, error: 'Enter a price.' };
  }
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(value)) {
    return { ok: false, error: 'Enter a price such as 4.99.' };
  }
  const price = Number(value);
  if (price <= 0) {
    return { ok: false, error: 'The price must be more than 0.' };
  }
  if ((value.split('.')[1] ?? '').length > 2) {
    return { ok: false, error: 'A price has at most two decimals.' };
  }
  if (price > MAX_EDITION_PRICE) {
    return { ok: false, error: `The price can be at most ${formatPrice(MAX_EDITION_PRICE)}.` };
  }
  return { ok: true, value: price };
}

/** A number of copies as Inventory accepts it: a whole number from 1 to 10,000 (`EditionEndpoints.MaxCopies`). */
export function readCopies(text: string): Reading {
  const value = text.trim();
  if (value === '') {
    return { ok: false, error: 'Enter the number of copies.' };
  }
  const copies = Number(value);
  return /^\d+$/.test(value) && copies >= 1 && copies <= MAX_EDITION_COPIES
    ? { ok: true, value: copies }
    : { ok: false, error: COPIES_RULE };
}

/** A validation problem's messages for the form's own fields; the rest (`videoId`, `request`) is not a field's. */
export function formFieldErrors(error: unknown): FieldMessages {
  const { format, price, copies } = fieldErrors(error);
  return { format, price, copies };
}

/**
 * The price and the copies as typed, and what to say at each field. Nothing is said until the creator first tries to
 * send the form; from then on each field says what is wrong while they type. A message from the service (`serverErrors`)
 * stays at its field until that field changes.
 */
export function useEditionDraft(initial: { price: string; copies: string }) {
  const [draft, setDraft] = useState(initial);
  const [tried, setTried] = useState(false);
  const [serverErrors, setServerErrors] = useState<FieldMessages>({});
  const price = readPrice(draft.price);
  const copies = readCopies(draft.copies);
  const errors: FieldMessages = {
    format: serverErrors.format,
    price: (tried && !price.ok ? price.error : undefined) ?? serverErrors.price,
    copies: (tried && !copies.ok ? copies.error : undefined) ?? serverErrors.copies,
  };

  return {
    draft,
    price,
    copies,
    errors,
    setServerErrors,
    change(field: 'price' | 'copies', text: string) {
      setDraft((current) => ({ ...current, [field]: text }));
      setServerErrors((current) => ({ ...current, [field]: undefined }));
    },
    clearServerError(field: EditionField) {
      setServerErrors((current) => ({ ...current, [field]: undefined }));
    },
    /** Marks the form as tried and returns both numbers, or null when a field is wrong (its message is then shown). */
    read(): { price: number; copies: number } | null {
      setTried(true);
      return price.ok && copies.ok ? { price: price.value, copies: copies.value } : null;
    },
  };
}
