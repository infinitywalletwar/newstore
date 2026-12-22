import { useMutation } from '@tanstack/react-query';
import { browserLocation } from '../../api/browser-location';
import { api } from '../../api/endpoints';
import { isStatus } from '../../api/http';
import { problemTitle } from '../../api/problem';
import { Button } from '../../ui/Button';
import { formatPrice } from '../../ui/format';
import { Notice } from '../../ui/Notice';

/**
 * Pay: Payments opens a checkout at the provider and answers with its address, and the browser goes there (a full-page
 * navigation; the provider sends the buyer back to this page). A failure shows the problem's title next to the
 * button, except a 401: the shell already says the session ended, so the page adds nothing.
 */
export function PayAction({ orderId, price }: { orderId: string; price: number }) {
  const pay = useMutation({
    mutationFn: () => api.orders.pay(orderId),
    onSuccess: ({ checkoutUrl }) => {
      browserLocation().href = checkoutUrl;
    },
  });
  // After a success the browser is on its way out: the button stays busy, so a second click cannot open a second
  // checkout before the provider's page replaces this one.
  const busy = pay.isPending || pay.isSuccess;
  const error = pay.isError && !isStatus(pay.error, 401) ? problemTitle(pay.error) : null;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-4">
        <Button variant="primary" size="lg" data-testid="pay" loading={busy} onClick={() => pay.mutate()}>
          Pay {formatPrice(price)}
        </Button>
        <p className="text-sm text-ink-muted">You pay on the payment provider&apos;s page, then come back here.</p>
      </div>
      {error && (
        <Notice tone="danger" data-testid="pay-error">
          {error}
        </Notice>
      )}
    </div>
  );
}
