import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Skeleton } from './Skeleton';

/** The `rounded-*` classes of an element: there must be exactly one, or the one that wins depends on the CSS order. */
const radii = (element: HTMLElement) => [...element.classList].filter((name) => name.startsWith('rounded-'));

describe('skeleton', () => {
  it('Skeleton_takes_its_one_radius_from_its_shape', () => {
    render(
      <>
        <Skeleton data-testid="md" className="h-4 w-40" />
        <Skeleton data-testid="lg" shape="lg" className="aspect-video" />
        <Skeleton data-testid="full" shape="full" className="size-9" />
      </>,
    );

    expect(radii(screen.getByTestId('md'))).toEqual(['rounded-md']);
    expect(radii(screen.getByTestId('lg'))).toEqual(['rounded-lg']);
    expect(radii(screen.getByTestId('full'))).toEqual(['rounded-full']);
    expect(screen.getByTestId('full')).toHaveClass('size-9');
  });
});
