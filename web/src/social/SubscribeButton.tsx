import { useQueryClient } from '@tanstack/react-query';
import { api } from '../api/endpoints';
import { queries } from '../api/queries';
import { session } from '../auth/session';
import { Button, type ButtonProps } from '../ui/Button';
import { CheckIcon } from '../ui/icons';
import { useOptimisticWrite, writeScope } from './use-optimistic-write';

/**
 * Subscribe to a channel, for every page that offers it (the watch page's channel row, the channel's header). `held` is
 * what the server holds, as the page last read it. A click shows at once: `subscribed` is the click on its way in place
 * of `held`. A success goes into the page's cache through `confirm`; a failure shows `held` again, with `failure`, the
 * problem's title. Either way the list of followed channels (the left menu's) is read again.
 *
 * A signed-out viewer's click starts the sign-in, which comes back to the page.
 */
export function useSubscribe({
  channelId,
  held,
  signedOut,
  confirm,
}: {
  channelId: string;
  held: boolean;
  signedOut: boolean;
  confirm: (to: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const write = useOptimisticWrite<boolean>({
    scope: writeScope.subscription(channelId),
    send: (to) => (to ? api.channels.subscribe(channelId) : api.channels.unsubscribe(channelId)),
    confirm,
    onSettled: () => void queryClient.invalidateQueries({ queryKey: queries.mySubscriptions().queryKey }),
  });
  const subscribed = write.pending ? write.pending.to : held;
  const press = () => {
    if (signedOut) {
      session.signIn();
    } else {
      write.change(!subscribed);
    }
  };
  return { subscribed, press, failure: write.failure };
}

/**
 * Subscribe / Subscribed. The label says the state, so the button has no `aria-pressed`: a toggle's label must not change
 * with its state (WAI-ARIA APG, Button pattern).
 */
export function SubscribeButton({ subscribed, ...rest }: { subscribed: boolean } & ButtonProps) {
  return (
    <Button
      data-testid="subscribe"
      variant={subscribed ? 'ghost' : 'secondary'}
      leading={subscribed ? <CheckIcon className="size-4" /> : undefined}
      {...rest}
    >
      {subscribed ? 'Subscribed' : 'Subscribe'}
    </Button>
  );
}
