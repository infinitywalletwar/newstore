import { useId, type ComponentProps, type ReactNode } from 'react';
import { cx } from './cx';
import { CloseIcon, SearchIcon } from './icons';

// No radius or height here: two classes for one property on one element do not override each other by their order in
// `className`, so each control adds its own.
const CONTROL =
  'w-full border border-line-strong bg-surface text-ink placeholder:text-ink-faint ' +
  'transition-[border-color,background-color] duration-(--duration-fast) ease-out hover:bg-raised ' +
  'focus-visible:border-accent focus-visible:outline-offset-0 disabled:opacity-45 aria-invalid:border-danger';

/** A one-line text input. Every prop goes to the `<input>`. Give it a visible label with `Field`, or an `aria-label`. */
export function Input({ className, ...rest }: ComponentProps<'input'>) {
  return <input className={cx(CONTROL, 'h-10 rounded-md px-3', className)} {...rest} />;
}

export function Textarea({ className, rows = 3, ...rest }: ComponentProps<'textarea'>) {
  return <textarea rows={rows} className={cx(CONTROL, 'resize-y rounded-md px-3 py-2', className)} {...rest} />;
}

/** A native `<select>` in the app's colours. Every prop goes to the `<select>`; the options are its children. */
export function Select({ className, ...rest }: ComponentProps<'select'>) {
  return <select className={cx(CONTROL, 'h-10 rounded-md pr-8 pl-3', className)} {...rest} />;
}

/** What `Field` hands its control, so the label, the hint and the error are tied to it. */
export interface FieldControlProps {
  id: string;
  'aria-describedby': string | undefined;
  'aria-invalid': true | undefined;
}

export interface FieldProps {
  label: string;
  /** A line of help under the control. */
  hint?: ReactNode;
  /** What is wrong with the value. Shown instead of the hint and announced. */
  error?: ReactNode;
  className?: string;
  children: (control: FieldControlProps) => ReactNode;
}

/**
 * A label, a control and the line under it:
 * `<Field label="Title">{(control) => <Input {...control} value={title} onChange={...} />}</Field>`.
 */
export function Field({ label, hint, error, className, children }: FieldProps) {
  const id = useId();
  const noteId = `${id}-note`;
  return (
    <div className={cx('flex flex-col gap-1.5', className)}>
      <label htmlFor={id} className="text-sm font-medium text-ink">
        {label}
      </label>
      {children({
        id,
        'aria-describedby': hint || error ? noteId : undefined,
        'aria-invalid': error ? true : undefined,
      })}
      {error ? (
        <p id={noteId} role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : (
        hint && (
          <p id={noteId} className="text-sm text-ink-muted">
            {hint}
          </p>
        )
      )}
    </div>
  );
}

export interface SearchInputProps extends Omit<ComponentProps<'input'>, 'type' | 'value' | 'onChange'> {
  value: string;
  onValueChange: (value: string) => void;
}

/** A search box with its icon and a button that clears it. Every other prop (`data-testid`, `aria-label`) goes to the `<input>`. */
export function SearchInput({ value, onValueChange, className, ...rest }: SearchInputProps) {
  return (
    <div className={cx('relative', className)}>
      <SearchIcon className="pointer-events-none absolute top-1/2 left-3.5 size-4.5 -translate-y-1/2 text-ink-faint" />
      <input
        type="search"
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        className={cx(CONTROL, 'h-12 rounded-full pr-11 pl-11 text-base [&::-webkit-search-cancel-button]:hidden')}
        {...rest}
      />
      {value !== '' && (
        <button
          type="button"
          aria-label="Clear the search"
          onClick={() => onValueChange('')}
          className="absolute top-1/2 right-2 grid size-8 -translate-y-1/2 place-items-center rounded-full text-ink-muted transition-colors duration-(--duration-fast) hover:bg-hover hover:text-ink"
        >
          <CloseIcon className="size-4" />
        </button>
      )}
    </div>
  );
}
