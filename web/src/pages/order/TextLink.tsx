import type { ReactNode } from 'react';
import { Link } from 'react-router';

/** A link inside a sentence: underlined, in the text's own colour, so the accent stays on the page's main action. */
export function TextLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link
      to={to}
      className="font-medium text-ink underline decoration-line-strong underline-offset-2 transition-colors duration-(--duration-fast) hover:decoration-ink"
    >
      {children}
    </Link>
  );
}
