import { useId } from 'react';
import { cx } from '../../ui/cx';
import { SearchInput, Select } from '../../ui/Field';
import { SegmentedControl } from '../../ui/SegmentedControl';
import {
  ROW_STATUSES,
  type RowStatus,
  type StatusCounts,
  type StudioFilters as Filters,
  type StudioSort,
} from './filters';

export interface StudioFiltersProps {
  filters: Filters;
  /** What the search box shows: the creator's own text, which the address follows. */
  text: string;
  counts: StatusCounts;
  onSearch: (text: string) => void;
  onStatus: (status: RowStatus | undefined) => void;
  onSort: (sort: StudioSort) => void;
  className?: string;
}

/** The value of the "All" pill. Not a status, and never written to the address. */
const ALL = 'all';

/**
 * The controls of the studio's list: a search by title and the sort on one line from `sm` up, and under them the
 * status pills on one line, each with how many rows choosing it would show.
 */
export function StudioFilters({ filters, text, counts, onSearch, onStatus, onSort, className }: StudioFiltersProps) {
  const sortId = useId();
  return (
    <div className={cx('flex flex-col gap-3', className)}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <SearchInput
          value={text}
          onValueChange={onSearch}
          placeholder="Search your videos"
          aria-label="Search your videos"
          data-testid="studio-search"
          className="w-full sm:flex-1"
        />
        <div className="flex items-center gap-2.5">
          <label htmlFor={sortId} className="text-sm font-medium text-ink-muted">
            Sort
          </label>
          <Select
            id={sortId}
            data-testid="studio-sort"
            value={filters.sort}
            onChange={(event) => onSort(event.target.value === 'title' ? 'title' : 'newest')}
            className="sm:w-44"
          >
            <option value="newest">Newest first</option>
            <option value="title">Title, A to Z</option>
          </Select>
        </div>
      </div>
      {/* One line that scrolls sideways: seven pills wrap to three rows on a phone. */}
      <SegmentedControl
        label="Status"
        overflow="scroll"
        data-testid="studio-filter"
        options={[
          { value: ALL, label: 'All', count: counts.all },
          ...ROW_STATUSES.map((status) => ({ value: status, label: status, count: counts[status] })),
        ]}
        value={filters.status ?? ALL}
        onValueChange={(value) => onStatus(value === ALL ? undefined : value)}
      />
    </div>
  );
}
