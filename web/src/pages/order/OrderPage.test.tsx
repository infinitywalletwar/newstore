import { defaultScheduler, notifyManager, onlineManager } from '@tanstack/react-query';
import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { replaceBrowserLocation } from '../../api/browser-location';
import type { Order, OrderStatus, ShipmentSummary } from '../../api/models';
import { fakeApi, json, problem } from '../../test/fake-api';
import { renderPage } from '../../test/render';
import { OrderPage } from './OrderPage';

const ORDER = 'GET /api/orders/o1';
const PAY = 'POST /api/orders/o1/pay';
const SHIPMENTS = 'GET /api/me/shipments';

const order = (over: Partial<Order> = {}): Order => ({
  id: 'o1',
  editionId: 'e1',
  videoId: 'v1',
  format: 'Digital',
  price: 9.5,
  status: 'Reserved',
  reservedUntil: '2026-01-01T01:00:00Z',
  checkoutUrl: null,
  copyNumber: null,
  ...over,
});
const summary = (over: Partial<ShipmentSummary> = {}): ShipmentSummary => ({
  id: 'sh1',
  orderId: 'o1',
  copyNumber: 7,
  videoId: 'v1',
  status: 'InTransit',
  createdAt: '2026-01-01T00:00:00Z',
  deliveredAt: null,
  ...over,
});
const completedDvd = () => order({ status: 'Completed', format: 'Dvd', copyNumber: 7 });

// Orders' answers to a Pay that Payments refused (pull request #322), and to one whose hold had already run out: each time
// it has closed the order before it answers.
const PAYMENT_REFUSED = {
  type: 'urn:newstore:problem:payment-refused',
  title: 'The payment could not be started. The copy went back on sale.',
};
const TOO_LATE_TO_PAY = {
  type: 'urn:newstore:problem:too-late-to-pay',
  title:
    'Too little time was left on the hold to start a payment. The copy went back on sale; you can order again if copies remain.',
};
const ORDER_EXPIRED = {
  type: 'urn:newstore:problem:order-expired',
  title: 'The reservation ran out of time. The copy went back on sale.',
};

const renderOrder = () => renderPage(<OrderPage />, { path: '/orders/:id', route: '/orders/o1' });

/**
 * Moves the fake clock by `ms` and lets everything that is then due happen inside `act`: the requests the page makes,
 * their answers, and the renders they cause. The polling tests use plain fake timers, not `shouldAdvanceTime`: they
 * count requests at the millisecond (1999 ms, then 1 more), and a clock that also follows real time would blur that.
 */
const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

describe('order page', () => {
  // TanStack Query tells React about an answer in a `setTimeout(callback, 0)` by default (`notifyManager.setScheduler`
  // in its reference). Under fake timers a zero-delay timer made while the clock is being advanced is due 1 ms later,
  // so the render would trail the answer by a millisecond each test would have to add. In a microtask it lands in the
  // same millisecond as the answer.
  beforeEach(() => notifyManager.setScheduler(queueMicrotask));
  afterEach(() => notifyManager.setScheduler(defaultScheduler));

  it('Order_page_polls_until_completed_and_shows_the_copy_number', async () => {
    vi.useFakeTimers();
    const api = fakeApi();
    api.on(ORDER, json(order({ status: 'Paying' })));
    renderOrder();
    await advance(0);
    expect(screen.getByTestId('order-status')).toHaveTextContent('Paying');
    expect(screen.queryByTestId('pay')).toBeNull();

    await advance(1000);
    expect(api.calls(ORDER)).toHaveLength(2);
    api.on(ORDER, json(order({ status: 'Completed', copyNumber: 7 })));
    await advance(1000);
    expect(api.calls(ORDER)).toHaveLength(3);

    expect(screen.getByTestId('copy-number')).toHaveTextContent(/^7$/);
    await advance(5000);
    expect(api.calls(ORDER)).toHaveLength(3);
  });

  it('Order_page_stops_polling_after_two_minutes', async () => {
    vi.useFakeTimers();
    const api = fakeApi();
    api.on(ORDER, json(order({ status: 'Paying' })));
    renderOrder();
    await advance(0);
    for (let i = 0; i < 120; i++) {
      await advance(1000);
      expect(api.calls(ORDER)).toHaveLength(i + 2);
    }

    expect(screen.getByTestId('poll-timeout')).toHaveTextContent('Still processing, refresh later');
    await advance(5000);
    expect(api.calls(ORDER)).toHaveLength(121);
  });

  it('Order_page_keeps_polling_after_a_failed_poll', async () => {
    vi.useFakeTimers();
    const api = fakeApi();
    api.on(ORDER, json(order({ status: 'Paying' })));
    renderOrder();
    await advance(0);

    api.on(ORDER, problem(503, { title: 'Down' }));
    await advance(1000);
    expect(screen.getByTestId('refresh-failed')).toHaveTextContent("Couldn't refresh the status; trying again.");
    expect(screen.getByTestId('refresh-failed')).toHaveAttribute('role', 'status');
    expect(screen.getByTestId('order-status')).toHaveTextContent('Paying');

    api.on(ORDER, json(order({ status: 'Completed', copyNumber: 7 })));
    await advance(1000);
    expect(screen.queryByTestId('refresh-failed')).toBeNull();
    expect(screen.getByTestId('copy-number')).toHaveTextContent('7');
  });

  it('Order_page_gives_up_at_the_limit_when_every_poll_fails', async () => {
    vi.useFakeTimers();
    const api = fakeApi();
    api.on(ORDER, json(order({ status: 'Paying' })));
    renderOrder();
    await advance(0);
    api.on(ORDER, problem(503));
    for (let i = 0; i < 120; i++) {
      await advance(1000);
      expect(api.calls(ORDER)).toHaveLength(i + 2);
    }

    expect(screen.getByTestId('poll-timeout')).toHaveTextContent('Still processing, refresh later');
    // Polling has stopped, so the failed read is not "trying again": it offers the read instead.
    expect(screen.getByTestId('refresh-failed')).toHaveTextContent(/^Couldn't refresh the status\.Try again$/);
    await advance(5000);
    expect(api.calls(ORDER)).toHaveLength(121);
  });

  it.each<[OrderStatus, number]>([
    ['Reserved', 1],
    ['Expired', 1],
    ['Failed', 1],
    ['Refunded', 1],
    ['Refunding', 6],
  ])('Order_page_asks_again_only_while_the_status_moves_by_itself: %s', async (status, calls) => {
    vi.useFakeTimers();
    const api = fakeApi();
    api.on(ORDER, json(order({ status })));
    renderOrder();
    await advance(0);
    expect(screen.getByTestId('order-status')).toHaveTextContent(status);

    await advance(5000);
    expect(api.calls(ORDER)).toHaveLength(calls);
  });

  it('Order_page_pay_sends_the_browser_to_the_checkout', async () => {
    const location = replaceBrowserLocation({
      origin: window.location.origin,
      pathname: '/orders/o1',
      search: '',
      href: '',
    });
    const api = fakeApi();
    api.on(ORDER, json(order()));
    const pay = api.hold(PAY);
    const { user } = renderOrder();
    expect(await screen.findByTestId('reserved-until')).toHaveAttribute('dateTime', '2026-01-01T01:00:00Z');

    await user.click(screen.getByTestId('pay'));
    await pay.request;
    // On its way: a second click must not send a second call.
    expect(screen.getByTestId('pay')).toBeDisabled();
    pay.respond(json({ checkoutUrl: 'http://localhost:8105/pay/abc' }));

    await waitFor(() => expect(location.href).toBe('http://localhost:8105/pay/abc'));
    expect(api.calls(PAY)).toHaveLength(1);
    // The browser is leaving: the button stays disabled until the checkout's page replaces this one.
    expect(screen.getByTestId('pay')).toBeDisabled();
  });

  it('Order_page_pay_shows_the_problem_title_and_can_be_tried_again', async () => {
    const api = fakeApi();
    api.on(ORDER, json(order()));
    api.on(PAY, problem(409, { title: 'The hold has ended.' }));
    const { user } = renderOrder();

    await user.click(await screen.findByTestId('pay'));

    const error = await screen.findByTestId('pay-error');
    expect(error).toHaveTextContent('The hold has ended.');
    expect(error).toHaveAttribute('role', 'alert');
    expect(screen.getByTestId('pay')).toBeEnabled();
    // Every 409 reads the order again, whatever its type, a 409 without one included: here it is still Reserved.
    expect(api.calls(ORDER)).toHaveLength(2);

    // Trying again clears the old message while the new call is on its way.
    const again = api.hold(PAY);
    await user.click(screen.getByTestId('pay'));
    await again.request;
    expect(screen.queryByTestId('pay-error')).toBeNull();
  });

  it('Order_page_pay_shows_nothing_on_a_401', async () => {
    const api = fakeApi();
    api.on(ORDER, json(order()));
    api.on(PAY, problem(401, { type: 'urn:newstore:problem:session-expired', title: 'Your session ended.' }));
    const { user } = renderOrder();

    await user.click(await screen.findByTestId('pay'));

    // The shell says that the session ended; the page adds nothing and lets the buyer try again after signing in.
    await waitFor(() => expect(screen.getByTestId('pay')).toBeEnabled());
    expect(screen.queryByTestId('pay-error')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each<[string, OrderStatus, string, { type: string; title: string }]>([
    ['payment-refused', 'Failed', 'The payment failed.', PAYMENT_REFUSED],
    ['too-late-to-pay', 'Expired', 'The hold ended before the payment arrived.', TOO_LATE_TO_PAY],
    ['order-expired', 'Expired', 'The hold ended before the payment arrived.', ORDER_EXPIRED],
  ])('Order_page_pay_reads_the_order_again_after_a_409: %s', async (_problem, status, headline, refusal) => {
    const api = fakeApi();
    api.on(ORDER, json(order()));
    const { user } = renderOrder();
    const pay = await screen.findByTestId('pay');
    api.on(PAY, problem(409, refusal));
    api.on(ORDER, json(order({ status })));

    await user.click(pay);

    // The page shows the order as Orders has it now: closed, with its own headline and no Pay.
    const heading = await screen.findByRole('heading', { name: headline });
    expect(screen.getByTestId('order-status')).toHaveTextContent(status);
    expect(screen.queryByTestId('pay')).toBeNull();
    expect(api.calls(ORDER)).toHaveLength(2);
    // The 409's title stays, under the headline: it says what became of the click, which the order cannot.
    const error = await screen.findByTestId('pay-error');
    expect(error).toHaveTextContent(refusal.title);
    expect(error).toHaveAttribute('role', 'alert');
    expect(heading.compareDocumentPosition(error)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('Order_page_pay_stays_busy_until_the_order_is_read_again_after_a_409', async () => {
    const api = fakeApi();
    api.on(ORDER, json(order()));
    const { user } = renderOrder();
    const pay = await screen.findByTestId('pay');
    api.on(PAY, problem(409, PAYMENT_REFUSED));
    const reread = api.hold(ORDER);

    await user.click(pay);
    await reread.request;
    // The 409 is in and the order is not: Pay stays busy, so no second click reaches an order Orders already closed.
    expect(screen.getByTestId('pay')).toBeDisabled();
    expect(screen.queryByTestId('pay-error')).toBeNull();

    reread.respond(json(order({ status: 'Failed' })));
    expect(await screen.findByTestId('pay-error')).toHaveTextContent(PAYMENT_REFUSED.title);
    expect(screen.queryByTestId('pay')).toBeNull();
    expect(api.calls(PAY)).toHaveLength(1);
  });

  it.each<[OrderStatus, { type: string; title: string }, Order, () => Promise<HTMLElement>]>([
    [
      'Paying',
      // Orders' answer while another request is changing the order (`Answer` in OrderEndpoints.cs).
      { type: 'urn:newstore:problem:order-busy', title: 'The order is being changed by another request. Try again.' },
      order({ status: 'Paying' }),
      () => screen.findByRole('heading', { name: 'Waiting for the payment.' }),
    ],
    [
      'Completed',
      { type: 'urn:newstore:problem:order-closed', title: 'The order is Completed.' },
      order({ status: 'Completed', copyNumber: 7 }),
      () => screen.findByTestId('copy-number'),
    ],
  ])('Order_page_pay_drops_the_409s_title_once_the_order_has_moved_on: %s', async (_status, refusal, now, shown) => {
    const api = fakeApi();
    api.on(ORDER, json(order()));
    const { user, queryClient } = renderOrder();
    const pay = await screen.findByTestId('pay');
    api.on(PAY, problem(409, refusal));
    api.on(ORDER, json(now));

    await user.click(pay);
    await shown();
    // Until the mutation has settled, its title could not show yet; once it has, React gets one more turn to render.
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    await act(async () => {});

    // The order moved on: "Try again" or "The order is Completed." would contradict what the page now shows.
    expect(screen.queryByTestId('pay-error')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('Order_page_pay_keeps_a_503s_title_off_an_order_that_closed_later', async () => {
    const api = fakeApi();
    api.on(ORDER, json(order()));
    api.on(
      PAY,
      problem(503, {
        type: 'urn:newstore:problem:dependency-unavailable',
        title: 'A service this order depends on is unavailable. Try again.',
      }),
    );
    const { user } = renderOrder();
    await user.click(await screen.findByTestId('pay'));
    expect(await screen.findByTestId('pay-error')).toBeInTheDocument();

    // The network comes back after the hold ran out: TanStack Query reads the stale order again, and it is Expired.
    api.on(ORDER, json(order({ status: 'Expired' })));
    act(() => {
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });

    expect(
      await screen.findByRole('heading', { name: 'The hold ended before the payment arrived.' }),
    ).toBeInTheDocument();
    // The 503 said "Try again", and there is no Pay to press: only a 409 explains why an order closed.
    expect(screen.queryByTestId('pay-error')).toBeNull();
  });

  it('Order_page_pay_offers_to_read_the_order_again_when_the_read_after_a_409_fails', async () => {
    const api = fakeApi();
    api.on(ORDER, json(order()));
    const { user } = renderOrder();
    const pay = await screen.findByTestId('pay');
    api.on(PAY, problem(409, PAYMENT_REFUSED));
    api.on(ORDER, problem(503, { title: 'Down' }));

    await user.click(pay);

    // The read after the 409 failed, and a Reserved order is not polled: the notice says so and offers the read.
    expect(await screen.findByTestId('pay-error')).toHaveTextContent(PAYMENT_REFUSED.title);
    const notice = screen.getByTestId('refresh-failed');
    expect(notice).toHaveTextContent(/^Couldn't refresh the status\.Try again$/);
    expect(notice).toHaveAttribute('role', 'status');

    api.on(ORDER, json(order({ status: 'Failed' })));
    await user.click(within(notice).getByRole('button', { name: 'Try again' }));

    expect(await screen.findByRole('heading', { name: 'The payment failed.' })).toBeInTheDocument();
    expect(screen.queryByTestId('refresh-failed')).toBeNull();
    expect(screen.queryByTestId('pay')).toBeNull();
    expect(api.calls(ORDER)).toHaveLength(3);
  });

  it.each<[string, Response | null, string]>([
    [
      'a_503',
      // Orders' answer when Inventory or Payments does not answer (src/Services/Orders/Problems.cs).
      problem(503, {
        type: 'urn:newstore:problem:dependency-unavailable',
        title: 'A service this order depends on is unavailable. Try again.',
      }),
      'A service this order depends on is unavailable. Try again.',
    ],
    // No route for Pay: the fake rejects the call as the browser does when nothing answers.
    ['no_answer', null, 'Something went wrong. Try again.'],
  ])('Order_page_pay_leaves_the_order_payable_after_%s', async (_case, reply, title) => {
    const api = fakeApi();
    api.on(ORDER, json(order()));
    if (reply) {
      api.on(PAY, reply);
    }
    const { user } = renderOrder();

    await user.click(await screen.findByTestId('pay'));

    // Nothing changed at Orders: the title shows under Pay, the order is still payable, and it is not read again.
    const error = await screen.findByTestId('pay-error');
    expect(error).toHaveTextContent(title);
    expect(screen.getByTestId('pay').compareDocumentPosition(error)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.getByTestId('pay')).toBeEnabled();
    expect(screen.getByTestId('order-status')).toHaveTextContent('Reserved');
    expect(api.calls(ORDER)).toHaveLength(1);
  });

  it.each<[OrderStatus, string]>([
    ['Refunding', 'Your payment is being refunded.'],
    ['Refunded', 'Your payment was refunded.'],
  ])('Order_page_says_what_a_refund_means_without_naming_its_cause: %s', async (status, title) => {
    fakeApi().on(ORDER, json(order({ status })));
    renderOrder();

    expect(await screen.findByRole('heading', { name: title })).toBeInTheDocument();
    // Since pull request #321 a late payment still gets the copy when one is on the shelf; the order does not say why
    // this one could not, so the page names no cause.
    expect(
      screen.getByText('It arrived after the hold had ended, and the copy could not be given to you.'),
    ).toBeInTheDocument();
  });

  it('Order_page_says_when_there_is_no_such_order', async () => {
    fakeApi().on(ORDER, problem(404, { title: 'Not Found' }));
    renderOrder();

    expect(await screen.findByText('No such order.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Browse videos' })).toHaveAttribute('href', '/');
    expect(screen.queryByTestId('order-status')).toBeNull();
  });

  it('Order_page_shows_the_problem_title_when_the_first_load_fails', async () => {
    const api = fakeApi();
    api.on(ORDER, problem(503, { title: 'The service is not available. Try again in a moment.' }));
    const { user } = renderOrder();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The service is not available. Try again in a moment.');

    api.on(ORDER, json(order({ status: 'Paying' })));
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByTestId('order-status')).toHaveTextContent('Paying');
  });

  it('Order_page_offers_the_sign_in_after_a_401', async () => {
    fakeApi().on(ORDER, problem(401));
    renderOrder();

    expect(await screen.findByText('Sign in to see this order.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.queryByTestId('order-status')).toBeNull();
  });

  it('Order_page_leaves_an_ended_session_to_the_shell', async () => {
    fakeApi().on(
      ORDER,
      problem(401, { type: 'urn:newstore:problem:session-expired', title: 'Your session ended. Sign in again.' }),
    );
    renderOrder();

    expect(await screen.findByText('Sign in to see this order.')).toBeInTheDocument();
    // The shell shows "Your session ended. Sign in again." with its own Sign in; the page says neither a second time.
    expect(screen.queryByText(/Your session ended/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('Order_page_links_a_completed_dvd_order_to_its_tracking_page', async () => {
    vi.useFakeTimers();
    const api = fakeApi();
    api.on(ORDER, json(completedDvd()));
    api.on(SHIPMENTS, json([]));
    renderOrder();
    await advance(0);
    expect(api.calls(SHIPMENTS)).toHaveLength(1);
    expect(screen.getByTestId('shipment-pending')).toHaveTextContent('Preparing your shipment…');
    expect(screen.queryByTestId('track-link')).toBeNull();

    await advance(1999);
    expect(api.calls(SHIPMENTS)).toHaveLength(1);
    api.on(SHIPMENTS, json([summary({ id: 'other', orderId: 'o0' }), summary()]));
    await advance(1);
    expect(api.calls(SHIPMENTS)).toHaveLength(2);

    expect(screen.queryByTestId('shipment-pending')).toBeNull();
    expect(screen.getByTestId('track-link')).toHaveAttribute('href', '/shipments/sh1');
    await advance(10_000);
    expect(api.calls(SHIPMENTS)).toHaveLength(2);
  });

  it('Order_page_gives_up_looking_for_the_shipment_after_a_minute', async () => {
    vi.useFakeTimers();
    const api = fakeApi();
    api.on(ORDER, json(completedDvd()));
    api.on(SHIPMENTS, json([]));
    renderOrder();
    await advance(0);
    for (let i = 0; i < 30; i++) {
      await advance(2000);
      expect(api.calls(SHIPMENTS)).toHaveLength(i + 2);
    }

    expect(screen.queryByTestId('shipment-pending')).toBeNull();
    expect(screen.getByTestId('shipment-late')).toHaveTextContent('Look in My copies later');
    await advance(10_000);
    expect(api.calls(SHIPMENTS)).toHaveLength(31);
  });

  it('Order_page_keeps_looking_for_the_shipment_after_a_failed_call', async () => {
    vi.useFakeTimers();
    const api = fakeApi();
    api.on(ORDER, json(completedDvd()));
    api.on(SHIPMENTS, problem(503));
    renderOrder();
    await advance(0);
    expect(screen.getByTestId('shipment-pending')).toBeInTheDocument();

    api.on(SHIPMENTS, json([summary()]));
    await advance(2000);
    expect(screen.getByTestId('track-link')).toHaveAttribute('href', '/shipments/sh1');
  });

  it('Order_page_asks_for_nothing_more_after_it_is_left', async () => {
    vi.useFakeTimers();
    const api = fakeApi();
    api.on(ORDER, json(completedDvd()));
    const pending = api.hold(SHIPMENTS);
    const { unmount } = renderOrder();
    await advance(0);
    await pending.request;

    unmount();
    pending.respond(json([]));
    await advance(10_000);

    expect(api.calls(SHIPMENTS)).toHaveLength(1);
    expect(api.calls(ORDER)).toHaveLength(1);
  });

  it('Order_page_shows_no_track_link_for_a_digital_order', async () => {
    const api = fakeApi();
    api.on(ORDER, json(order({ status: 'Completed', format: 'Digital', copyNumber: 7 })));
    renderOrder();

    expect(await screen.findByTestId('copy-number')).toHaveTextContent('7');
    expect(api.calls(SHIPMENTS)).toHaveLength(0);
    expect(screen.queryByTestId('track-link')).toBeNull();
    expect(screen.queryByTestId('shipment-pending')).toBeNull();
  });
});
