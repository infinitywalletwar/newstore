import { useMutation } from '@tanstack/react-query';
import { useRef } from 'react';
import { isStatus } from '../../api/http';
import type { VideoMe } from '../../api/models';
import { problemTitle } from '../../api/problem';

/**
 * What the page knows of the viewer's own reaction and subscription (Community's `GET /api/videos/{id}/me`), which
 * every social control depends on.
 */
export type Social =
  /** The session or `/me` has not answered yet: the controls are there, disabled. */
  | { state: 'waiting' }
  /** A click starts the sign-in, which comes back to this page. `/me` is never asked: its 401 would sign out the page. */
  | { state: 'signed-out' }
  /** `/me` failed (Community down, or the gateway's 404 until it routes Community): disabled, under the page's note. */
  | { state: 'off' }
  | { state: 'on'; me: VideoMe };

/**
 * A write of a state the server keeps (a reaction, a subscription), on screen before the server has it.
 *
 * `change(from, to)` calls `show(to, from)` at once, then sends `to`. The calls share a mutation `scope`, so they go out
 * one at a time in the order of the clicks; each sets an absolute state, so the last one decides. When the latest call
 * fails, `show` puts back what the server last confirmed and `failure` has the problem's title. An earlier call's failure
 * changes nothing on screen: the later call, already shown, is the one the server gets next.
 */
export function useOptimisticWrite<T>({
  scope,
  send,
  show,
  onSettled,
}: {
  scope: string;
  send: (to: T) => Promise<void>;
  show: (to: T, from: T) => void;
  onSettled?: () => void;
}) {
  /** The server's state as far as the answered calls tell: the first call's `from`, then each success's `to`. */
  const confirmed = useRef<{ value: T } | null>(null);
  const inFlight = useRef(0);
  const write = useMutation({
    scope: { id: scope },
    mutationFn: ({ to }: { from: T; to: T }) => send(to),
    // Runs at once, even while an earlier call of the scope holds this one back (TanStack Query's `Mutation.execute`).
    onMutate: ({ from, to }) => {
      if (inFlight.current++ === 0) {
        confirmed.current = { value: from };
      }
      show(to, from);
    },
    onSuccess: (_data, { to }) => {
      confirmed.current = { value: to };
    },
    onSettled: () => {
      inFlight.current -= 1;
      onSettled?.();
    },
  });

  return {
    change: (from: T, to: T) =>
      write.mutate(
        { from, to },
        {
          // Passed to `mutate`, it runs for the latest call only ("Consecutive mutations" in TanStack Query's guide).
          onError: (_error, variables) => {
            if (confirmed.current) {
              show(confirmed.current.value, variables.to);
            }
          },
        },
      ),
    /** The latest call's failure. A 401 has none: the session store has signed the viewer out. */
    failure: write.isError && !isStatus(write.error, 401) ? problemTitle(write.error) : null,
  };
}
