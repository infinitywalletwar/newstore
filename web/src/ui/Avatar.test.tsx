import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Avatar } from './Avatar';

describe('avatar', () => {
  it('Has_one_size_class_per_size_and_the_large_one_for_a_channels_header', () => {
    const sizeOf = (size?: 'sm' | 'md' | 'lg') => {
      const { container } = render(<Avatar name="Orbital Kitchen" size={size} />);
      return [...(container.firstElementChild?.classList ?? [])].filter((name) => name.startsWith('size-'));
    };

    expect(sizeOf()).toEqual(['size-9']);
    expect(sizeOf('sm')).toEqual(['size-7']);
    expect(sizeOf('lg')).toEqual(['size-16']);
  });

  it('Shows_initials_and_is_hidden_from_a_screen_reader', () => {
    const { container } = render(<Avatar name="Orbital Kitchen" />);

    expect(container.firstElementChild).toHaveTextContent('OK');
    expect(container.firstElementChild).toHaveAttribute('aria-hidden', 'true');
  });
});
