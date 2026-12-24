import { useMutation } from '@tanstack/react-query';
import { isStatus } from '../api/http';
import { problemTitle } from '../api/problem';

/**
 * The scope of each kind of write, one per thing written: two writes of one thing run one at a time whichever page
 * sent them (the watch page's Subscribe and the channel page's), and writes of different things run side by side.
 */
export const writeScope = {
  reaction: (videoId: string) => `reaction:${videoId}`,
  subscription: (channelId: string) => `subscription:${channelId}`,
};

/**
 * A write of a state the server keeps (a reaction, a subscription), on screen before the server has it. Shared by the
 * pages with social controls; the base owns this folder (`web/ARCHITECTURE.md`, "Folders").
 *
 * `change(to)` sends `to`. Until the latest call has answered, `pending` is `{ to }`, and the control shows that in
 * place of what the server holds. The cache holds only what the server has confirmed: `confirm(to)` writes it after
 * each success. So a failure has nothing to undo: the control shows the cache again, with whatever a refetch brought
 * meanwhile (TanStack Query reads stale entries again on reconnect). `confirm` is the mutation's own `onSuccess`, which
 * runs even when the control has left the page by then.
 *
 * The calls share a mutation `scope` (`writeScope`), so they reach the server one at a time, in the order of the
 * clicks. Each sets an absolute state, so the last one decides, and `pending` follows the latest click: an older
 * call's answer cannot undo a newer one.
 */
export function useOptimisticWrite<T>({
  scope,
  send,
  confirm,
  onSettled,
}: {
  scope: string;
  send: (to: T) => Promise<void>;
  confirm: (to: T) => void;
  onSettled?: () => void;
}) {
  const write = useMutation({
    scope: { id: scope },
    mutationFn: (to: T) => send(to),
    onSuccess: (_data, to) => confirm(to),
    onSettled,
  });
  return {
    change: (to: T) => write.mutate(to),
    /** The latest click, while its call (or one before it) is on its way. A box, because `to` may be `null`. */
    pending: write.isPending ? { to: write.variables } : null,
    /** The latest call's failure. A 401 has none: the session store has signed the viewer out. */
    failure: write.isError && !isStatus(write.error, 401) ? problemTitle(write.error) : null,
  };
}
