import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/http';
import { renderPage } from '../test/render';
import { useOptimisticWrite, writeScope } from './use-optimistic-write';

/** The calls `send` made, each waiting until the test answers it. */
function server() {
  const calls: { to: boolean; answer: () => void; fail: (error: unknown) => void }[] = [];
  const send = (to: boolean) => new Promise<void>((answer, fail) => calls.push({ to, answer, fail }));
  return { calls, send };
}

/** A follow button as a page would build one: it shows the click on its way in place of the server's `held`. */
function Follow({
  name,
  send,
  confirm,
  held = false,
}: {
  name: string;
  send: (to: boolean) => Promise<void>;
  confirm: (to: boolean) => void;
  held?: boolean;
}) {
  const write = useOptimisticWrite<boolean>({ scope: writeScope.subscription('c1'), send, confirm });
  const following = write.pending ? write.pending.to : held;
  return (
    <section aria-label={name}>
      <button type="button" aria-pressed={following} onClick={() => write.change(!following)}>
        Follow
      </button>
      {write.failure && <p role="alert">{write.failure}</p>}
    </section>
  );
}

const button = (name: string) => within(screen.getByRole('region', { name })).getByRole('button');

describe('optimistic write', () => {
  it('A_success_is_confirmed_after_the_control_has_left', async () => {
    const api = server();
    const confirm = vi.fn<(to: boolean) => void>();
    const { user, unmount } = renderPage(<Follow name="row" send={api.send} confirm={confirm} />);

    await user.click(button('row'));
    expect(button('row')).toHaveAttribute('aria-pressed', 'true');
    // The viewer opens another video before Community answers: the page's controls are gone.
    unmount();
    api.calls[0]!.answer();

    await waitFor(() => expect(confirm).toHaveBeenCalledWith(true));
  });

  it('An_older_failure_does_not_undo_a_newer_click', async () => {
    const api = server();
    const confirm = vi.fn<(to: boolean) => void>();
    const { user } = renderPage(<Follow name="row" send={api.send} confirm={confirm} />);

    await user.click(button('row'));
    await user.click(button('row'));
    // The second click waits for the first call; the screen shows the second click.
    expect(api.calls.map((c) => c.to)).toEqual([true]);
    expect(button('row')).toHaveAttribute('aria-pressed', 'false');

    api.calls[0]!.fail(new ApiError(503, { title: 'Try again.' }));
    await waitFor(() => expect(api.calls.map((c) => c.to)).toEqual([true, false]));
    expect(button('row')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByRole('alert')).toBeNull();

    api.calls[1]!.answer();
    await waitFor(() => expect(confirm).toHaveBeenCalledWith(false));
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it('A_failure_shows_the_title_and_a_401_shows_none', async () => {
    const api = server();
    const { user } = renderPage(<Follow name="row" send={api.send} confirm={() => {}} />);

    await user.click(button('row'));
    api.calls[0]!.fail(new ApiError(409, { title: 'You cannot subscribe to your own channel.' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('You cannot subscribe to your own channel.');
    expect(button('row')).toHaveAttribute('aria-pressed', 'false');

    await user.click(button('row'));
    api.calls[1]!.fail(new ApiError(401, null));
    await waitFor(() => expect(button('row')).toHaveAttribute('aria-pressed', 'false'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('Two_pages_writes_of_one_channel_run_one_at_a_time', async () => {
    const api = server();
    const { user } = renderPage(
      <>
        <Follow name="watch page" send={api.send} confirm={() => {}} />
        <Follow name="channel page" send={api.send} confirm={() => {}} />
      </>,
    );

    await user.click(button('watch page'));
    await user.click(button('channel page'));
    // Both show at once; the second call goes out only after the first has answered.
    expect(button('channel page')).toHaveAttribute('aria-pressed', 'true');
    expect(api.calls).toHaveLength(1);
    api.calls[0]!.answer();
    await waitFor(() => expect(api.calls).toHaveLength(2));
  });
});
