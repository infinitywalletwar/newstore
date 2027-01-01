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
 * A 409 says the order may no longer be what the page shows: Orders refused the Pay and closed the order (`Failed`
 * after `payment-refused`, `Expired` after `too-late-to-pay` or `order-expired`), the order had already moved on
 * (`order-closed`), or another request is changing it (`order-busy`). So the order is read again, and the page shows
 * it as Orders has it now. The read is returned from `onError`, so TanStack Query awaits it before the mutation leaves
 * `pending` (`Mutation.execute` in `@tanstack/query-core`): Pay stays busy while the order is read, so no second click
 * goes out meanwhile. If that read fails, the page keeps the order it had, Pay included, and its notice offers to read
 * it again (`RefreshFailed` in OrderDetails.tsx); a second Pay is safe, because Orders answers it from the order it
 * stored.
 *
 * Any other failure (a 503, no answer) is not read again: the order stays payable, and Pay can be tried again for the
 * same reason.
 *
 * The page holds the mutation (`OrderDetails`), not `PayAction`, because its message must outlive the button: a closed
 * order has no Pay, but the 409's title still says what became of the click. `useMutation` keeps its observer in the
 * calling component's state (`React.useState` in `@tanstack/react-query`'s `useMutation.ts`), and React discards a
 * component's state when it stops rendering it (react.dev, "Preserving and Resetting State").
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

/** The Pay button of a `Reserved` order, and a failed Pay's title right under it. */
export function PayAction({ pay, price }: { pay: Pay; price: number }) {
  // After a success the browser is on its way out: the button stays busy, so a second click cannot open a second
  // checkout before the provider's page replaces this one.
  const busy = pay.isPending || pay.isSuccess;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-4">
        <Button variant="primary" size="lg" data-testid="pay" loading={busy} onClick={() => pay.mutate()}>
          Pay {formatPrice(price)}
        </Button>
        <p className="text-sm text-ink-muted">You pay on the payment provider&apos;s page, then come back here.</p>
      </div>
      <PayError pay={pay} />
    </div>
  );
}

/**
 * The failed Pay's title. Only three statuses show it: `Reserved` under Pay (`PayAction`), and `Failed` and `Expired`
 * under their headline (`closed`), where only a 409's title shows, because it says why Orders closed the order. Another
 * failure there (a 503's "Try again.", no answer) happened while the order was payable, and a later read (a reconnect)
 * found it closed for some other reason. Any other status means the order moved on, and a title such as `order-busy`'s
 * "Try again." or "The order is Completed." would contradict the page. Nothing for a 401: the shell already says the
 * session ended. A new Pay clears it while it is on its way (the mutation is `pending` again).
 */
export function PayError({ pay, closed = false }: { pay: Pay; closed?: boolean }) {
  if (!pay.isError || isStatus(pay.error, 401) || (closed && !isStatus(pay.error, 409))) {
    return null;
  }
  return (
    <Notice tone="danger" data-testid="pay-error">
      {problemTitle(pay.error)}
    </Notice>
  );
}
