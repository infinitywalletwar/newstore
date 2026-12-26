import { useMutation, useQueryClient } from '@tanstack/react-query';
import { browserLocation } from '../../api/browser-location';
import { api } from '../../api/endpoints';
import { isStatus } from '../../api/http';
import { problemTitle } from '../../api/problem';
import { queries } from '../../api/queries';
import { Button } from '../../ui/Button';
import { formatPrice } from '../../ui/format';
import { Notice } from '../../ui/Notice';

/**
 * Pay: Payments opens a checkout at the provider and answers with its address, and the browser goes there (a full-page
 * navigation; the provider sends the buyer back to this page).
 *
 * A 409 says the order is no longer what the page shows: Orders refused the Pay and closed the order (`Failed` after
 * `payment-refused`, `Expired` after `order-expired`), or the order had already moved on. So the order is read again,
 * and the page shows it as Orders has it now. The read is returned from `onError`, so TanStack Query awaits it before
 * the mutation leaves `pending` (`Mutation.execute` in `@tanstack/query-core`): Pay stays busy until the order is back,
 * and the buyer never gets a second click on an order that is already closed. Any other failure (a 503, no answer)
 * changed nothing at Orders: the order stays payable and is not read again.
 *
 * The page holds the mutation (`OrderDetails`), not `PayAction`, because its message must outlive the button: a closed
 * order has no Pay, but the 409's title still says what became of the click.
 */
export function usePay(orderId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.orders.pay(orderId),
    onSuccess: ({ checkoutUrl }) => {
      browserLocation().href = checkoutUrl;
    },
    onError: (error) =>
      isStatus(error, 409) ? queryClient.invalidateQueries({ queryKey: queries.order(orderId).queryKey }) : undefined,
  });
}

export type Pay = ReturnType<typeof usePay>;

/** The Pay button of a `Reserved` order. */
export function PayAction({ pay, price }: { pay: Pay; price: number }) {
  // After a success the browser is on its way out: the button stays busy, so a second click cannot open a second
  // checkout before the provider's page replaces this one.
  const busy = pay.isPending || pay.isSuccess;
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-4">
      <Button variant="primary" size="lg" data-testid="pay" loading={busy} onClick={() => pay.mutate()}>
        Pay {formatPrice(price)}
      </Button>
      <p className="text-sm text-ink-muted">You pay on the payment provider&apos;s page, then come back here.</p>
    </div>
  );
}

/**
 * The failed Pay's title, under what the order shows: Pay while it is still payable, the closed order's headline after
 * a 409 closed it. Nothing for a 401: the shell already says the session ended. A new Pay clears it while it is on its
 * way (the mutation is `pending` again).
 */
export function PayError({ pay }: { pay: Pay }) {
  if (!pay.isError || isStatus(pay.error, 401)) {
    return null;
  }
  return (
    <Notice tone="danger" data-testid="pay-error">
      {problemTitle(pay.error)}
    </Notice>
  );
}
