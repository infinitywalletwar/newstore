import { keepPreviousData, notifyManager, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  useCallback,
  useEffect,
  useId,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import { useLocation, useNavigate, useNavigationType, useSearchParams } from 'react-router';
import { queries, searchTextOf } from '../api/queries';
import { cx } from '../ui/cx';
import { SearchInput } from '../ui/Field';
import { SearchIcon } from '../ui/icons';

/** The pause after the last key before the search runs: one request for a word, not one per letter. */
export const SEARCH_DELAY_MS = 250;

/** Suggestions start at this many characters, as Catalog's do. */
const SUGGEST_FROM = 2;

/** What the box puts in a navigation's `state`, so it can tell its own change of the address from anyone else's. */
interface BoxState {
  searchBox?: boolean;
}
const OWN: BoxState = { searchBox: true };

/**
 * The search box in the top bar, on every page. The search text lives in the address, `/?q=`, so a search can be
 * reloaded, shared and reached with Back; the box keeps its own text only while the viewer types.
 *
 * - On the home page typing filters the grid: after a pause the address becomes `/?q=` by replacement, so Back leaves
 *   the page instead of undoing letters. On any other page the pause takes the viewer to `/?q=`, as a new entry.
 * - From two characters a list of suggestions opens under the box (Catalog's titles that start with the text). A
 *   failed call shows no list and no error. Choosing one searches for it at once.
 * - The list closes when the grid shows its answer for the typed text, on Escape and when the box loses the focus.
 *   So it is never on top of a card a viewer is about to click (tests/e2e types, then clicks a card at once). Moving
 *   into the list with the arrow keys keeps it open: the viewer asked for it.
 *
 * The keyboard follows WAI-ARIA's combobox pattern: the focus stays in the box, the arrows move the active option
 * (`aria-activedescendant`), Enter takes it, Escape closes the list.
 */
export function SearchBox({ className }: { className?: string }) {
  const location = useLocation();
  const navigationType = useNavigationType();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const onHome = location.pathname === '/';
  const q = onHome ? (params.get('q') ?? '') : null;

  const [text, setText] = useState(q ?? '');
  /** The text changed since the last search: the pause is running. */
  const [typing, setTyping] = useState(false);
  const [focused, setFocused] = useState(false);
  /** Escape or a choice closed the list; typing opens it again. */
  const [dismissed, setDismissed] = useState(false);
  /** The option the arrows point at, or -1. */
  const [active, setActive] = useState(-1);

  // The address moved. When the box moved it, the box is already ahead of it. When anyone else did (a link, Back, the
  // home page's "See all videos"), a search still waiting is dropped, so it cannot take the viewer away from where they
  // went, and on the home page the box shows the address's text. Back restores an entry's state, the box's mark
  // included, so a POP is never the box's own.
  const [seenKey, setSeenKey] = useState(location.key);
  if (location.key !== seenKey) {
    setSeenKey(location.key);
    const own = navigationType !== 'POP' && (location.state as BoxState | null)?.searchBox === true;
    if (!own) {
      setTyping(false);
      if (q !== null) {
        setText(q);
      }
    }
  }

  const search = useCallback(
    (value: string) => {
      setTyping(false);
      if (onHome ? value === q : value.trim() === '') {
        return;
      }
      // The box owns `q` and nothing else: a new search starts on its first page, and the rest of the address stays.
      const next = new URLSearchParams(onHome ? params : undefined);
      next.delete('page');
      if (value) {
        next.set('q', value);
      } else {
        next.delete('q');
      }
      const query = next.toString();
      navigate({ pathname: '/', search: query ? `?${query}` : '' }, { replace: onHome, state: OWN });
    },
    [onHome, q, params, navigate],
  );

  useEffect(() => {
    if (!typing) {
      return;
    }
    const timer = setTimeout(() => search(text), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [typing, text, search]);

  const term = text.trim();
  const suggestions = useQuery({
    ...queries.suggestions(term),
    enabled: focused && term.length >= SUGGEST_FROM,
    // The last list stays while the next one loads, so it does not blink at every key.
    placeholderData: keepPreviousData,
  });
  // An error has no data: no list, and nothing to say. Until Catalog has the endpoint, that is every call.
  const options = term.length >= SUGGEST_FROM ? (suggestions.data ?? []) : [];
  const answered = useGridAnswered(text);
  const open = focused && !dismissed && options.length > 0 && (active >= 0 || !answered);
  const activeOption = open ? options[active] : undefined;

  const listId = useId();
  const optionId = (index: number) => `${listId}-${index}`;

  const type = (value: string) => {
    setText(value);
    setTyping(true);
    setDismissed(false);
    setActive(-1);
  };
  const choose = (title: string) => {
    setText(title);
    setDismissed(true);
    setActive(-1);
    search(title);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setDismissed(true);
    search(text);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && options.length > 0) {
      // The arrows move through the list, not the caret through the text.
      event.preventDefault();
      setDismissed(false);
      setActive((current) =>
        event.key === 'ArrowDown' ? (current + 1) % options.length : (current <= 0 ? options.length : current) - 1,
      );
    } else if (event.key === 'Enter' && activeOption !== undefined) {
      // The option, not the form.
      event.preventDefault();
      choose(activeOption);
    } else if (event.key === 'Escape' && open) {
      event.preventDefault();
      setDismissed(true);
      setActive(-1);
    }
  };

  return (
    <form role="search" aria-label="Videos" onSubmit={submit} className={cx('relative', className)}>
      <SearchInput
        value={text}
        onValueChange={type}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          setActive(-1);
        }}
        onKeyDown={onKeyDown}
        placeholder="Search videos"
        aria-label="Search videos"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={activeOption !== undefined ? optionId(active) : undefined}
        autoComplete="off"
        data-testid="search"
      />
      {open && (
        <ul
          id={listId}
          role="listbox"
          aria-label="Suggestions"
          data-testid="search-suggestions"
          className="absolute inset-x-0 top-full z-40 mt-2 animate-fade-in overflow-hidden rounded-lg border border-line bg-raised py-2 shadow-pop"
        >
          {options.map((title, index) => (
            // An option of the listbox pattern: the keyboard reaches it through the box, so it is no tab stop.
            <li
              key={title}
              id={optionId(index)}
              role="option"
              aria-selected={index === active}
              data-testid="search-suggestion"
              // Keeps the focus in the box: a blur first would close the list before the click arrives.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(title)}
              className={cx(
                'flex cursor-pointer items-center gap-3 px-4 py-2.5 text-sm text-ink transition-colors duration-(--duration-fast) hover:bg-hover',
                index === active && 'bg-hover',
              )}
            >
              <SearchIcon className="size-4 shrink-0 text-ink-faint" />
              <span className="truncate">{title}</span>
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}

/**
 * True while a grid on screen shows its answer, good or bad, for `text`: an active query of `videos` or `videosGrid`
 * with that `q` that is no longer pending. It watches TanStack Query's cache as `useIsFetching` does, through a
 * subscription and a snapshot, so it works whichever grid the home page shows.
 */
function useGridAnswered(text: string): boolean {
  const cache = useQueryClient().getQueryCache();
  const subscribe = useCallback((onChange: () => void) => cache.subscribe(notifyManager.batchCalls(onChange)), [cache]);
  return useSyncExternalStore(subscribe, () =>
    cache
      .findAll({ type: 'active' })
      .some((query) => searchTextOf(query.queryKey) === text && query.state.status !== 'pending'),
  );
}
