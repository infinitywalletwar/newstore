import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { StatTile } from './StatTile';

describe('stat tile', () => {
  it('Reads_as_a_term_and_its_value_inside_a_list', () => {
    render(
      <dl>
        <StatTile label="Sold" value={37} hint="of 100" data-testid="edition-sold" />
      </dl>,
    );

    const tile = screen.getByTestId('edition-sold');
    expect(screen.getByRole('term')).toHaveTextContent('Sold');
    expect(screen.getByRole('definition')).toHaveTextContent('37');
    expect(tile).toHaveTextContent('of 100');
  });
});
