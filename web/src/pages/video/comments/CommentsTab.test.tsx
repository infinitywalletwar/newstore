import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, onTestFinished } from 'vitest';
import { replaceBrowserLocation } from '../../../api/browser-location';
import type { Author, Comment, CommentsPage, RepliesPage } from '../../../api/models';
import { queries } from '../../../api/queries';
import { session } from '../../../auth/session';
import { fakeApi, json, noContent, problem, type FakeApi } from '../../../test/fake-api';
import { renderPage } from '../../../test/render';
import { VideoTabs } from '../VideoTabs';

const COMMENTS = 'GET /api/videos/v1/comments';
const REPLIES = 'GET /api/comments/c1/replies';
const POST = 'POST /api/videos/v1/comments';
const mira: Author = { id: 'u-mira', name: 'Mira', avatarPath: null, channelSlug: null };
/** The signed-in viewer: `sub` in the session is `id` in the comments they wrote. */
const ann: Author = { id: 'u-ann', name: 'Ann', avatarPath: null, channelSlug: null };
const comment = (id: string, over: Partial<Comment> = {}): Comment => ({
  id,
  videoId: 'v1',
  parentId: null,
  text: `Comment ${id}`,
  author: mira,
  byCreator: false,
  likes: 0,
  replies: 0,
  pinned: false,
  edited: false,
  createdAt: '2026-12-20T10:00:00Z',
  likedByMe: false,
  ...over,
});
const page = (items: Comment[], nextCursor: string | null = null): CommentsPage => ({
  commentsEnabled: true,
  total: items.length,
  items,
  nextCursor,
});

/** The tabs of `/videos/v1` at `route`, as the watch page shows them under the description once the video is in. */
const open = (route = '/videos/v1') =>
  renderPage(<VideoTabs videoId="v1" videoLoaded />, { path: '/videos/:id', route });

/** The session answered: Ann signed in, or nobody. Until it answers, neither the form nor its sign-in shows. */
async function signIn(api: FakeApi, signedIn = true) {
  api.on(
    'GET /auth/user',
    json(
      signedIn
        ? { isAuthenticated: true, sub: ann.id, name: ann.name, logoutUrl: '/auth/logout' }
        : { isAuthenticated: false },
    ),
  );
  await session.load();
}

/** The `data-comment-id` of every item with `testId`, in the page's order. */
const ids = (testId: 'comment' | 'reply') => screen.queryAllByTestId(testId).map((item) => item.dataset['commentId']);
const tab = (name: string) => screen.getAllByTestId('video-tab').find((t) => t.dataset['tab'] === name)!;
const count = () => within(tab('comments')).getByTestId('comments-count');

/** Chooses Delete in the menu of `item`, a comment or a reply of the viewer's, and confirms it. */
async function remove(user: ReturnType<typeof open>['user'], item: HTMLElement) {
  await user.click(within(item).getByTestId('comment-menu'));
  await user.click(await screen.findByTestId('comment-delete'));
  const dialog = await screen.findByRole('dialog', { name: 'Delete this comment?' });
  await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
}

describe('comments tab', () => {
  it('Comments_show_their_author_and_the_creator_pin_and_edited_marks', async () => {
    const kitchen: Author = { id: 'u-kit', name: 'Orbital Kitchen', avatarPath: null, channelSlug: 'orbital-kitchen' };
    fakeApi().on(
      COMMENTS,
      json(
        page([
          comment('c1', { author: kitchen, byCreator: true, pinned: true, likes: 14, replies: 3, text: 'Thanks!' }),
          comment('c2', { edited: true, likes: 6, text: 'The light at 3:10 is unreal.' }),
        ]),
      ),
    );
    open();

    await screen.findAllByTestId('comment');
    expect(ids('comment')).toEqual(['c1', 'c2']);
    const [pinned, edited] = screen.getAllByTestId('comment') as [HTMLElement, HTMLElement];

    // An author with a channel is its name, a link to it; the creator's comment is marked, and this one is pinned.
    expect(pinned).toHaveTextContent('Thanks!');
    expect(within(pinned).getByTestId('comment-author')).toHaveAttribute('href', '/channels/orbital-kitchen');
    expect(within(pinned).getByTestId('comment-author')).toHaveTextContent('Orbital Kitchen');
    expect(within(pinned).getByTestId('comment-creator')).toBeInTheDocument();
    expect(within(pinned).getByTestId('comment-pinned')).toBeInTheDocument();
    expect(within(pinned).queryByTestId('comment-edited')).toBeNull();
    expect(within(pinned).getByTestId('comment-like-count')).toHaveTextContent('14');
    expect(within(pinned).getByTestId('replies-toggle')).toHaveTextContent('3 replies');

    // An author without one is a name, not a link; an edited comment says so.
    const author = within(edited).getByTestId('comment-author');
    expect(author.tagName).not.toBe('A');
    expect(author).toHaveTextContent('Mira');
    expect(within(edited).queryByTestId('comment-creator')).toBeNull();
    expect(within(edited).queryByTestId('comment-pinned')).toBeNull();
    expect(within(edited).getByTestId('comment-edited')).toHaveTextContent('edited');
    expect(within(edited).getByTestId('comment-like')).toContainElement(
      within(edited).getByTestId('comment-like-count'),
    );
    expect(within(edited).getByTestId('comment-like-count')).toHaveTextContent('6');
    expect(within(edited).queryByTestId('replies-toggle')).toBeNull();
  });

  it('The_first_call_asks_for_sort_top', async () => {
    const api = fakeApi();
    api.on(COMMENTS, json(page([])));
    open();

    expect(await screen.findByTestId('comments-empty')).toHaveTextContent('No comments yet.');
    // Community's own default is `newest`, so the page's default is asked for by name.
    expect(api.calls(COMMENTS)).toHaveLength(1);
    expect(Object.fromEntries(api.calls(COMMENTS)[0]!.search)).toEqual({ sort: 'top' });
  });

  it('Sort_asks_for_the_other_order_and_lives_in_the_address', async () => {
    const api = fakeApi();
    api.on(COMMENTS, (request) => json(page([comment(request.search.get('sort') === 'newest' ? 'fresh' : 'liked')])));
    // A shared or reloaded address asks for its order.
    const { user, router } = open('/videos/v1?sort=newest');
    expect(await screen.findByText('Comment fresh')).toBeInTheDocument();
    expect(api.calls(COMMENTS)[0]!.search.get('sort')).toBe('newest');
    expect(screen.getByTestId('comment-sort')).toHaveValue('newest');

    const top = api.hold(COMMENTS);
    await user.selectOptions(screen.getByTestId('comment-sort'), 'top');
    expect((await top.request).search.get('sort')).toBe('top');
    // The last order stays on screen, dimmed, while the next one loads (ARCHITECTURE.md, "Stale").
    expect(screen.getByText('Comment fresh').closest('ul')).toHaveAttribute('aria-busy', 'true');
    top.respond(json(page([comment('liked')])));
    expect(await screen.findByText('Comment liked')).toBeInTheDocument();
    // The default is not written, and a sort replaces the address, as the studio's do: Back leaves the page.
    expect(router.state.location.search).toBe('');
    expect(router.state.historyAction).toBe('REPLACE');

    await user.selectOptions(screen.getByTestId('comment-sort'), 'newest');
    expect(await screen.findByText('Comment fresh')).toBeInTheDocument();
    expect(router.state.location.search).toBe('?sort=newest');
  });

  it('Load_more_follows_the_cursor_and_drops_a_repeat', async () => {
    const api = fakeApi();
    // Under `top`, a comment of the first page that lost likes before the second read comes again on it.
    api.on(COMMENTS, (request) =>
      json(
        request.search.get('cursor') === 'after-c2'
          ? page([comment('c2'), comment('c3')])
          : page([comment('c1'), comment('c2')], 'after-c2'),
      ),
    );
    const { user } = open();

    await user.click(await screen.findByTestId('load-more'));

    await waitFor(() => expect(ids('comment')).toEqual(['c1', 'c2', 'c3']));
    expect(Object.fromEntries(api.calls(COMMENTS)[1]!.search)).toEqual({ sort: 'top', cursor: 'after-c2' });
    // That page had no next one.
    expect(screen.queryByTestId('load-more')).toBeNull();
  });

  it('A_next_page_that_fails_keeps_the_comments_and_offers_try_again', async () => {
    const api = fakeApi();
    const first = page([comment('c1')], 'after-c1');
    api.on(COMMENTS, (request) => (request.search.get('cursor') === 'after-c1' ? problem(503) : json(first)));
    const { user } = open();

    await user.click(await screen.findByTestId('load-more'));

    // The notice takes Load more's place, and the comments already read stay.
    const notice = await screen.findByTestId('comments-error');
    expect(notice).toHaveTextContent('Could not load more comments.');
    expect(ids('comment')).toEqual(['c1']);
    expect(screen.queryByTestId('load-more')).toBeNull();

    api.on(COMMENTS, (request) => json(request.search.get('cursor') === 'after-c1' ? page([comment('c2')]) : first));
    await user.click(within(notice).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(ids('comment')).toEqual(['c1', 'c2']));
    expect(screen.queryByTestId('comments-error')).toBeNull();
    // Try again asked for the page that failed, not for the list from the start.
    expect(api.calls(COMMENTS).at(-1)!.search.get('cursor')).toBe('after-c1');
  });

  it('Replies_open_and_load_more', async () => {
    const api = fakeApi();
    api.on(COMMENTS, json(page([comment('c1', { replies: 3 })])));
    const reply = (id: string) => comment(id, { parentId: 'c1', text: `Reply ${id}` });
    const first: RepliesPage = { items: [reply('r1'), reply('r2')], nextCursor: 'after-r2' };
    const last: RepliesPage = { items: [reply('r3')], nextCursor: null };
    api.on(REPLIES, (request) => json(request.search.get('cursor') === 'after-r2' ? last : first));
    const { user } = open();

    const toggle = await screen.findByTestId('replies-toggle');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    // A disclosure: the name stays the count, `aria-expanded` carries the state, and `aria-controls` names the box the
    // replies go in, which is there while they are hidden too.
    expect(toggle).toHaveAccessibleName('3 replies');
    const box = document.getElementById(toggle.getAttribute('aria-controls') ?? '');
    expect(box).not.toBeNull();
    // Replies are read when they are opened, not before.
    expect(api.calls(REPLIES)).toHaveLength(0);

    await user.click(toggle);
    await waitFor(() => expect(ids('reply')).toEqual(['r1', 'r2']));
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(toggle).toHaveAccessibleName('3 replies');
    const r1 = screen.getAllByTestId('reply')[0]!;
    expect(screen.getByTestId('comment')).toContainElement(r1);
    expect(box).toContainElement(r1);
    expect(within(r1).getByTestId('comment-author')).toHaveTextContent('Mira');
    expect(r1).toHaveTextContent('Reply r1');

    await user.click(screen.getByTestId('replies-more'));
    await waitFor(() => expect(ids('reply')).toEqual(['r1', 'r2', 'r3']));
    expect(api.calls(REPLIES)[1]!.search.get('cursor')).toBe('after-r2');
    expect(screen.queryByTestId('replies-more')).toBeNull();

    await user.click(toggle);
    expect(ids('reply')).toEqual([]);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });

  it('Replies_that_fail_show_a_notice_with_try_again', async () => {
    const api = fakeApi();
    api.on(COMMENTS, json(page([comment('c1', { replies: 3 })])));
    api.on(REPLIES, problem(503));
    const reply = (id: string) => comment(id, { parentId: 'c1', text: `Reply ${id}` });
    const first: RepliesPage = { items: [reply('r1'), reply('r2')], nextCursor: 'after-r2' };
    const { user } = open();

    // The first page fails: a notice under the toggle, and Try again reads it again.
    await user.click(await screen.findByTestId('replies-toggle'));
    const failed = await screen.findByRole('alert');
    expect(failed).toHaveTextContent('Could not load the replies.');
    expect(screen.queryByTestId('replies-more')).toBeNull();
    api.on(REPLIES, (request) => (request.search.get('cursor') === 'after-r2' ? problem(503) : json(first)));
    await user.click(within(failed).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(ids('reply')).toEqual(['r1', 'r2']));
    expect(screen.queryByRole('alert')).toBeNull();

    // A later page fails: the replies read so far stay, the notice takes More replies' place, and Try again asks for
    // the page that failed.
    await user.click(screen.getByTestId('replies-more'));
    const later = await screen.findByRole('alert');
    expect(later).toHaveTextContent('Could not load the replies.');
    expect(ids('reply')).toEqual(['r1', 'r2']);
    expect(screen.queryByTestId('replies-more')).toBeNull();
    const last: RepliesPage = { items: [reply('r3')], nextCursor: null };
    api.on(REPLIES, (request) => json(request.search.get('cursor') === 'after-r2' ? last : first));
    await user.click(within(later).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(ids('reply')).toEqual(['r1', 'r2', 'r3']));
    expect(api.calls(REPLIES).at(-1)!.search.get('cursor')).toBe('after-r2');
  });

  it('A_comment_with_markup_is_shown_as_text', async () => {
    const text = '<img src="x" onerror="alert(1)"> is <b>bold</b>?\nA second line & a <script>.';
    fakeApi().on(COMMENTS, json(page([comment('c1', { text })])));
    open();

    const item = await screen.findByTestId('comment');
    // The same characters, as text: no element was made of them, and the line break is kept.
    const shown = within(item).getByText(text, { normalizer: (raw) => raw });
    expect(shown.textContent).toBe(text);
    expect(item.querySelector('img, b, script')).toBeNull();
    expect(shown).toHaveClass('whitespace-pre-line');
  });

  it('Comments_off_shows_the_note_and_no_list', async () => {
    fakeApi().on(COMMENTS, json({ ...page([]), commentsEnabled: false }));
    open();

    expect(await screen.findByTestId('comments-off')).toHaveTextContent('Comments are turned off for this video.');
    // The tab's label has no count either: its 0 would only say that nothing can be read.
    for (const id of ['comment', 'comment-sort', 'comments-empty', 'load-more', 'comments-count']) {
      expect(screen.queryByTestId(id), id).toBeNull();
    }
  });

  it('The_tabs_keep_the_sort', async () => {
    const api = fakeApi();
    api.on(COMMENTS, json(page([comment('fresh')])));
    const { user, router } = open('/videos/v1?sort=newest');
    expect(await screen.findByText('Comment fresh')).toBeInTheDocument();

    // Reviews and back again keeps the order the reader chose.
    await user.click(tab('reviews'));
    expect(await screen.findByText('Reviews are coming soon.')).toBeInTheDocument();
    expect(new URLSearchParams(router.state.location.search).get('sort')).toBe('newest');
    await user.click(tab('comments'));
    expect(await screen.findByTestId('comment-sort')).toHaveValue('newest');
    expect(router.state.location.search).toBe('?sort=newest');
    expect(api.calls(COMMENTS).every((call) => call.search.get('sort') === 'newest')).toBe(true);
  });

  it('The_tab_links_keep_the_sort_in_a_browser_without_URLSearchParams_size', async () => {
    // `size` came in Chrome 113 and Safari 17; Vite's default build target reaches back to Chrome 111 and Safari 16.4.
    const size = Object.getOwnPropertyDescriptor(URLSearchParams.prototype, 'size')!;
    Reflect.deleteProperty(URLSearchParams.prototype, 'size');
    onTestFinished(() => {
      Object.defineProperty(URLSearchParams.prototype, 'size', size);
    });
    fakeApi().on(COMMENTS, json(page([comment('fresh')])));
    open('/videos/v1?sort=newest');

    expect(await screen.findByText('Comment fresh')).toBeInTheDocument();
    expect(tab('reviews')).toHaveAttribute('href', '/videos/v1?sort=newest&tab=reviews');
    expect(tab('comments')).toHaveAttribute('href', '/videos/v1?sort=newest');
  });

  it('A_posted_comment_shows_first_and_the_count_grows', async () => {
    const api = fakeApi();
    await signIn(api);
    api.on(COMMENTS, json({ ...page([comment('c1'), comment('c2')]), total: 5 }));
    // Community answers with the comment as it stored it: trimmed, with its id and its author.
    api.on(POST, json(comment('new', { author: ann, text: 'First!' }), 201));
    const { user } = open();

    const text = await screen.findByTestId('comment-text');
    // Community's rule, 2,000 characters, which the browser counts as .NET does (UTF-16 units).
    expect(text).toHaveAttribute('maxlength', '2000');
    expect(screen.getByTestId('comment-submit')).toBeDisabled();
    await user.type(text, '  First!  ');
    await user.click(screen.getByTestId('comment-submit'));

    await waitFor(() => expect(ids('comment')).toEqual(['new', 'c1', 'c2']));
    expect(api.calls(POST).map((call) => call.body)).toEqual([{ text: '  First!  ' }]);
    expect(screen.getAllByTestId('comment')[0]).toHaveTextContent('First!');
    expect(count()).toHaveTextContent('6');
    expect(text).toHaveValue('');
  });

  it('A_read_on_its_way_does_not_undo_a_posted_comment', async () => {
    const api = fakeApi();
    await signIn(api);
    const before = page([comment('c1')]);
    api.on(COMMENTS, json(before));
    api.on(POST, json(comment('new', { author: ann, text: 'Fresh' }), 201));
    const { user, queryClient } = open();
    await user.type(await screen.findByTestId('comment-text'), 'Fresh');

    // A read of the list that left before the post arrived: its answer does not have the new comment.
    const stale = api.hold(COMMENTS);
    void queryClient.invalidateQueries({ queryKey: queries.comments('v1', 'top').queryKey });
    await stale.request;
    await user.click(screen.getByTestId('comment-submit'));
    await waitFor(() => expect(ids('comment')).toEqual(['new', 'c1']));

    // That read was stopped when the comment went into the cache, so its answer cannot take it off the page.
    stale.respond(json(before));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(ids('comment')).toEqual(['new', 'c1']);
  });

  it('A_posted_comment_that_a_read_already_brought_counts_once', async () => {
    const api = fakeApi();
    await signIn(api);
    const mine = comment('new', { author: ann, text: 'Fresh' });
    api.on(COMMENTS, json({ ...page([comment('c1')]), total: 5 }));
    const { user, queryClient } = open();
    const text = await screen.findByTestId('comment-text');
    await user.type(text, 'Fresh');
    const post = api.hold(POST);
    await user.click(screen.getByTestId('comment-submit'));
    await post.request;

    // Community stored the comment, and a read answered with it before the 201 arrived.
    api.on(COMMENTS, json({ ...page([mine, comment('c1')]), total: 6 }));
    await queryClient.refetchQueries({ queryKey: queries.comments('v1', 'top').queryKey });
    post.respond(json(mine, 201));

    // The 201 finds it in the list: no second copy, and the count stays Community's.
    await waitFor(() => expect(text).toHaveValue(''));
    expect(ids('comment')).toEqual(['new', 'c1']);
    expect(queryClient.getQueryData(queries.comments('v1', 'top').queryKey)?.pages[0]?.items).toHaveLength(2);
    expect(count()).toHaveTextContent('6');
  });

  it('A_reply_shows_under_its_parent', async () => {
    const api = fakeApi();
    await signIn(api);
    api.on(COMMENTS, json({ ...page([comment('c1', { replies: 2 })]), total: 3 }));
    const reply = (id: string, over: Partial<Comment> = {}) =>
      comment(id, { parentId: 'c1', text: `Reply ${id}`, ...over });
    const mine = reply('mine', { author: ann, text: 'Me too' });
    // The thread's first page does not have the new reply yet: it is on the next one.
    api.on(REPLIES, (request) =>
      json(
        request.search.get('cursor') === 'after-r2'
          ? { items: [mine], nextCursor: null }
          : { items: [reply('r1'), reply('r2')], nextCursor: 'after-r2' },
      ),
    );
    api.on(POST, json(mine, 201));
    const { user } = open();

    const parent = await screen.findByTestId('comment');
    expect(screen.queryByTestId('reply-form')).toBeNull();
    await user.click(within(parent).getByTestId('comment-reply'));
    const form = within(parent).getByTestId('reply-form');
    expect(within(form).getByTestId('reply-text')).toHaveFocus();
    // Reply opens the thread too: it is read while the reply is written.
    await waitFor(() => expect(ids('reply')).toEqual(['r1', 'r2']));
    await user.type(within(form).getByTestId('reply-text'), 'Me too');
    await user.click(within(form).getByTestId('reply-submit'));

    // The reply shows at the end of what was read of the thread; the form closes and the counts grow.
    await waitFor(() => expect(ids('reply')).toEqual(['r1', 'r2', 'mine']));
    expect(api.calls(POST).map((call) => call.body)).toEqual([{ text: 'Me too', parentId: 'c1' }]);
    expect(parent).toContainElement(screen.getAllByTestId('reply')[2]!);
    const toggle = within(parent).getByTestId('replies-toggle');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(toggle).toHaveAccessibleName('3 replies');
    expect(screen.queryByTestId('reply-form')).toBeNull();
    expect(count()).toHaveTextContent('4');

    // The next page of the thread has it too: it shows once.
    await user.click(screen.getByTestId('replies-more'));
    await waitFor(() => expect(screen.queryByTestId('replies-more')).toBeNull());
    expect(ids('reply')).toEqual(['r1', 'r2', 'mine']);
  });

  it('The_reply_form_gives_the_focus_back_to_Reply_when_it_closes', async () => {
    const api = fakeApi();
    await signIn(api);
    api.on(COMMENTS, json(page([comment('c1')])));
    api.on(POST, json(comment('mine', { parentId: 'c1', author: ann }), 201));
    api.on(REPLIES, json({ items: [], nextCursor: null }));
    const { user } = open();
    const reply = await screen.findByTestId('comment-reply');

    // Cancel takes the form, and the focus with it, away: Reply, which opened it, has the focus again.
    await user.click(reply);
    await user.click(within(screen.getByTestId('reply-form')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByTestId('reply-form')).toBeNull();
    expect(reply).toHaveFocus();

    // So does a posted reply.
    await user.click(reply);
    await user.type(screen.getByTestId('reply-text'), 'Me too');
    await user.click(screen.getByTestId('reply-submit'));
    await waitFor(() => expect(screen.queryByTestId('reply-form')).toBeNull());
    expect(reply).toHaveFocus();
  });

  it('A_401_at_the_comment_form_shows_nothing_and_offers_the_sign_in', async () => {
    const api = fakeApi();
    await signIn(api);
    api.on(COMMENTS, json(page([comment('c1')])));
    api.on(POST, problem(401));
    const { user } = open();
    await user.click(await screen.findByTestId('comment-reply'));
    await user.type(screen.getByTestId('comment-text'), 'Hello');
    await user.click(screen.getByTestId('comment-submit'));

    // As 8a's like and Subscribe: no message, since the session store has signed the viewer out, and the controls
    // offer the sign-in. The reply form that was open goes too.
    expect(await screen.findByTestId('sign-in-to-comment')).toBeInTheDocument();
    for (const id of ['comment-form', 'reply-form', 'comment-form-error']) {
      expect(screen.queryByTestId(id), id).toBeNull();
    }
  });

  it('A_401_at_the_reply_form_closes_it_and_Reply_starts_the_sign_in', async () => {
    const location = replaceBrowserLocation({
      origin: 'http://localhost',
      pathname: '/videos/v1',
      search: '',
      href: '',
    });
    const api = fakeApi();
    await signIn(api);
    api.on(COMMENTS, json(page([comment('c1')])));
    api.on(POST, problem(401));
    const { user } = open();
    await user.click(await screen.findByTestId('comment-reply'));
    await user.type(screen.getByTestId('reply-text'), 'Me too');
    await user.click(screen.getByTestId('reply-submit'));

    // No message and no form left to press again: the next press of Reply is the sign-in.
    expect(await screen.findByTestId('sign-in-to-comment')).toBeInTheDocument();
    expect(screen.queryByTestId('reply-form')).toBeNull();
    expect(screen.queryByTestId('comment-form-error')).toBeNull();
    await user.click(screen.getByTestId('comment-reply'));
    expect(location.href).toBe('/auth/login?returnUrl=%2Fvideos%2Fv1');
    expect(api.calls(POST)).toHaveLength(1);
  });

  it('A_409_from_the_reply_form_turns_the_tab_off', async () => {
    const api = fakeApi();
    await signIn(api);
    api.on(COMMENTS, json(page([comment('c1')])));
    api.on(POST, problem(409, { type: 'urn:newstore:problem:comments-off', title: 'Comments are turned off.' }));
    const { user } = open();
    await user.click(await screen.findByTestId('comment-reply'));
    await user.type(screen.getByTestId('reply-text'), 'Me too');
    await user.click(screen.getByTestId('reply-submit'));

    // The reply form shares the write, and its 409: the whole tab says so.
    expect(await screen.findByTestId('comments-off')).toBeInTheDocument();
    for (const id of ['comment', 'reply-form', 'comment-form', 'comment-form-error']) {
      expect(screen.queryByTestId(id), id).toBeNull();
    }
  });

  it('A_reply_after_a_failed_read_of_its_thread_reads_the_thread_again', async () => {
    const api = fakeApi();
    await signIn(api);
    api.on(COMMENTS, json({ ...page([comment('c1', { replies: 2 })]), total: 3 }));
    const reply = (id: string, over: Partial<Comment> = {}) =>
      comment(id, { parentId: 'c1', text: `Reply ${id}`, ...over });
    const mine = reply('mine', { author: ann, text: 'Me too' });
    api.on(REPLIES, problem(503));
    api.on(POST, json(mine, 201));
    const { user } = open();

    // Reply opens the thread, whose read fails: the thread has nothing to put the reply after.
    await user.click(await screen.findByTestId('comment-reply'));
    expect(await screen.findByText('Could not load the replies.')).toBeInTheDocument();
    api.on(REPLIES, json({ items: [reply('r1'), reply('r2')], nextCursor: 'after-r2' }));
    await user.type(screen.getByTestId('reply-text'), 'Me too');
    await user.click(screen.getByTestId('reply-submit'));

    // The write reads the thread's first page, then puts the reply after it.
    await waitFor(() => expect(ids('reply')).toEqual(['r1', 'r2', 'mine']));
    expect(api.calls(REPLIES)).toHaveLength(2);
    expect(screen.queryByText('Could not load the replies.')).toBeNull();
  });

  it('A_signed_out_click_starts_the_sign_in_and_comes_back', async () => {
    const location = replaceBrowserLocation({
      origin: 'http://localhost',
      pathname: '/videos/v1',
      search: '?sort=newest',
      href: '',
    });
    const api = fakeApi();
    await signIn(api, false);
    api.on(COMMENTS, json(page([comment('c1')])));
    const { user } = open('/videos/v1?sort=newest');

    // The form's place offers the sign-in, which comes back to this address.
    await user.click(await screen.findByTestId('sign-in-to-comment'));
    expect(location.href).toBe('/auth/login?returnUrl=%2Fvideos%2Fv1%3Fsort%3Dnewest');
    expect(screen.queryByTestId('comment-form')).toBeNull();

    // So does Reply, as 8a's like and Subscribe do.
    location.href = '';
    await user.click(screen.getByTestId('comment-reply'));
    expect(location.href).toBe('/auth/login?returnUrl=%2Fvideos%2Fv1%3Fsort%3Dnewest');
    expect(screen.queryByTestId('reply-form')).toBeNull();
    expect(screen.queryByTestId('comment-menu')).toBeNull();
    expect(api.calls(POST)).toHaveLength(0);
  });

  it('A_409_turns_the_tab_off_and_a_429_shows_at_the_form', async () => {
    const api = fakeApi();
    await signIn(api);
    api.on(COMMENTS, json(page([comment('c1')])));
    // The gateway's answer to the 11th comment in a minute (src/Gateway/Auth/Problems.cs).
    api.on(
      POST,
      problem(429, {
        type: 'urn:newstore:problem:too-many-requests',
        title: 'Too many requests. Try again in a moment.',
      }),
    );
    const { user } = open();

    const text = await screen.findByTestId('comment-text');
    await user.type(text, 'Eleventh');
    await user.click(screen.getByTestId('comment-submit'));

    // The problem's title at the form; the draft stays, to be sent again, and the list is as it was.
    expect(await screen.findByTestId('comment-form-error')).toHaveTextContent(
      'Too many requests. Try again in a moment.',
    );
    expect(screen.getByTestId('comment-form')).toContainElement(screen.getByTestId('comment-form-error'));
    expect(text).toHaveValue('Eleventh');
    expect(ids('comment')).toEqual(['c1']);

    // The creator turned comments off meanwhile: the whole tab says so.
    api.on(
      POST,
      problem(409, { type: 'urn:newstore:problem:comments-off', title: 'Comments are turned off for this video.' }),
    );
    await user.click(screen.getByTestId('comment-submit'));
    expect(await screen.findByTestId('comments-off')).toBeInTheDocument();
    for (const id of ['comment-form', 'comment', 'comment-sort', 'comments-count', 'comment-form-error']) {
      expect(screen.queryByTestId(id), id).toBeNull();
    }
  });

  it('A_text_the_server_refuses_shows_its_message_at_the_form', async () => {
    const api = fakeApi();
    await signIn(api);
    api.on(COMMENTS, json(page([])));
    api.on(
      POST,
      problem(400, {
        type: 'urn:newstore:problem:validation',
        title: 'One or more validation errors occurred.',
        errors: { text: ['text must be 1 to 2000 characters.'] },
      }),
    );
    const { user } = open();

    // An empty list still has the form: the first comment is written here.
    expect(await screen.findByTestId('comments-empty')).toBeInTheDocument();
    const text = screen.getByTestId('comment-text');
    await user.type(text, 'x');
    await user.click(screen.getByTestId('comment-submit'));

    // The field's own message, tied to the field.
    const error = await screen.findByTestId('comment-form-error');
    expect(error).toHaveTextContent('text must be 1 to 2000 characters.');
    expect(text).toHaveAttribute('aria-invalid', 'true');
    expect(text).toHaveAccessibleDescription('text must be 1 to 2000 characters.');
  });

  it('An_edited_comment_says_edited', async () => {
    const api = fakeApi();
    await signIn(api);
    api.on(COMMENTS, json(page([comment('c1', { author: ann, text: 'Teh crust' }), comment('c2')])));
    api.on('PATCH /api/comments/c1', json(comment('c1', { author: ann, text: 'The crust', edited: true })));
    const { user } = open();

    const [mine, other] = (await screen.findAllByTestId('comment')) as [HTMLElement, HTMLElement];
    // Only the viewer's own comment has the menu.
    expect(within(other).queryByTestId('comment-menu')).toBeNull();
    await user.click(within(mine).getByTestId('comment-menu'));
    await user.click(await screen.findByTestId('comment-edit'));

    // The text becomes a form in its place, with the focus in it.
    const box = within(mine).getByRole('textbox', { name: 'Edit your comment' });
    expect(box).toHaveValue('Teh crust');
    await waitFor(() => expect(box).toHaveFocus());
    await user.clear(box);
    await user.type(box, 'The crust');
    await user.click(within(mine).getByRole('button', { name: 'Save' }));

    expect(await within(mine).findByTestId('comment-edited')).toHaveTextContent('(edited)');
    expect(mine).toHaveTextContent('The crust');
    expect(within(mine).queryByRole('textbox')).toBeNull();
    expect(api.calls('PATCH /api/comments/c1').map((call) => call.body)).toEqual([{ text: 'The crust' }]);
  });

  it('A_deleted_comment_is_gone_at_once_and_stays_gone_when_the_list_is_read_again', async () => {
    const api = fakeApi();
    await signIn(api);
    const before = { ...page([comment('c1', { author: ann, replies: 2 }), comment('c2')]), total: 5 };
    api.on(COMMENTS, json(before));
    const { user, queryClient } = open();

    const mine = (await screen.findAllByTestId('comment'))[0]!;
    await user.click(within(mine).getByTestId('comment-menu'));
    await user.click(await screen.findByTestId('comment-delete'));
    const dialog = await screen.findByRole('dialog', { name: 'Delete this comment?' });
    // The question starts on Cancel (`ConfirmDialog`), and the menu that opened it does not take the focus back.
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus());

    // A read of the list that left before the delete arrived: its answer still has the comment.
    const stale = api.hold(COMMENTS);
    void queryClient.invalidateQueries({ queryKey: queries.comments('v1', 'top').queryKey });
    await stale.request;
    const deleting = api.hold('DELETE /api/comments/c1');
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await deleting.request;
    deleting.respond(noContent());

    // Gone at once, with its two replies off the count.
    await waitFor(() => expect(ids('comment')).toEqual(['c2']));
    expect(count()).toHaveTextContent('2');
    expect(screen.queryByRole('dialog')).toBeNull();
    // The menu that had the focus went with the comment: the focus is on the list it was in.
    await waitFor(() => expect(screen.getByRole('list', { name: 'Comments' })).toHaveFocus());
    // The read that was on its way must not bring it back (the design's anti-goal).
    stale.respond(json(before));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(ids('comment')).toEqual(['c2']);
  });

  it('An_edit_waits_for_a_change_and_gives_the_focus_back_to_the_menu', async () => {
    const api = fakeApi();
    await signIn(api);
    api.on(COMMENTS, json(page([comment('c1', { author: ann, text: 'The crust' })])));
    api.on('PATCH /api/comments/c1', json(comment('c1', { author: ann, text: 'The crumb', edited: true })));
    const { user } = open();
    const menu = await screen.findByTestId('comment-menu');
    const edit = async () => {
      await user.click(menu);
      await user.click(await screen.findByTestId('comment-edit'));
      return screen.getByRole('textbox', { name: 'Edit your comment' });
    };

    // Save waits for a change: the same text, spaces around it or not, would only mark the comment "(edited)".
    const box = await edit();
    const save = screen.getByRole('button', { name: 'Save' });
    expect(save).toBeDisabled();
    await user.type(box, '  ');
    expect(save).toBeDisabled();

    // Cancel takes the form, and the focus with it, away: the menu's button has the focus again.
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('textbox', { name: 'Edit your comment' })).toBeNull();
    expect(menu).toHaveFocus();

    // So does Save.
    await user.clear(await edit());
    await user.type(screen.getByRole('textbox', { name: 'Edit your comment' }), 'The crumb');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('The crumb')).toBeInTheDocument();
    expect(menu).toHaveFocus();
    expect(api.calls('PATCH /api/comments/c1').map((call) => call.body)).toEqual([{ text: 'The crumb' }]);
  });

  it('Deleting_the_last_comment_puts_the_focus_on_no_comments_yet', async () => {
    const api = fakeApi();
    await signIn(api);
    api.on(COMMENTS, json(page([comment('c1', { author: ann })])));
    api.on('DELETE /api/comments/c1', noContent());
    const { user } = open();

    await remove(user, await screen.findByTestId('comment'));

    // The list went with its last comment: the focus is on what took its place.
    const empty = await screen.findByTestId('comments-empty');
    await waitFor(() => expect(empty).toHaveFocus());
  });

  it('A_reply_of_yours_is_edited_in_its_thread', async () => {
    const api = fakeApi();
    await signIn(api);
    api.on(COMMENTS, json({ ...page([comment('c1', { replies: 1 })]), total: 2 }));
    const mine = comment('r1', { parentId: 'c1', author: ann, text: 'Teh crust' });
    api.on(REPLIES, json({ items: [mine], nextCursor: null }));
    api.on('PATCH /api/comments/r1', json({ ...mine, text: 'The crust', edited: true }));
    const { user } = open();
    await user.click(await screen.findByTestId('replies-toggle'));

    const reply = await screen.findByTestId('reply');
    await user.click(within(reply).getByTestId('comment-menu'));
    await user.click(await screen.findByTestId('comment-edit'));
    const box = within(reply).getByRole('textbox', { name: 'Edit your comment' });
    await user.clear(box);
    await user.type(box, 'The crust');
    await user.click(within(reply).getByRole('button', { name: 'Save' }));

    // The 200's body in the reply's place, in its thread.
    expect(await within(reply).findByTestId('comment-edited')).toBeInTheDocument();
    expect(reply).toHaveTextContent('The crust');
    expect(within(reply).getByTestId('comment-menu')).toHaveFocus();
  });

  it('Deleting_a_reply_takes_it_out_of_its_thread_and_the_counts', async () => {
    const api = fakeApi();
    await signIn(api);
    api.on(COMMENTS, json({ ...page([comment('c1', { replies: 2 })]), total: 3 }));
    const reply = (id: string) => comment(id, { parentId: 'c1', author: ann, text: `Reply ${id}` });
    api.on(REPLIES, json({ items: [reply('r1'), reply('r2')], nextCursor: null }));
    api.on('DELETE /api/comments/r1', noContent());
    api.on('DELETE /api/comments/r2', noContent());
    const { user } = open();
    const parent = await screen.findByTestId('comment');
    await user.click(within(parent).getByTestId('replies-toggle'));

    // Out of the thread, one reply fewer under its comment and on the tab; the focus on the replies.
    await remove(user, (await screen.findAllByTestId('reply'))[0]!);
    await waitFor(() => expect(ids('reply')).toEqual(['r2']));
    expect(within(parent).getByTestId('replies-toggle')).toHaveAccessibleName('1 reply');
    expect(count()).toHaveTextContent('2');
    await waitFor(() => expect(screen.getByRole('list', { name: 'Replies' })).toHaveFocus());

    // The last reply takes the thread's replies with it: the focus goes to the comment's Reply.
    await remove(user, screen.getByTestId('reply'));
    await waitFor(() => expect(screen.queryByTestId('reply')).toBeNull());
    expect(within(parent).queryByTestId('replies-toggle')).toBeNull();
    expect(count()).toHaveTextContent('1');
    await waitFor(() => expect(within(parent).getByTestId('comment-reply')).toHaveFocus());
  });

  it('A_401_at_the_edit_form_closes_it', async () => {
    const api = fakeApi();
    await signIn(api);
    api.on(COMMENTS, json(page([comment('c1', { author: ann, text: 'The crust' })])));
    api.on('PATCH /api/comments/c1', problem(401));
    const { user } = open();
    await user.click(await screen.findByTestId('comment-menu'));
    await user.click(await screen.findByTestId('comment-edit'));
    await user.type(screen.getByRole('textbox', { name: 'Edit your comment' }), '!');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    // As at the other forms: no message, and no form left to press again. The comment is as it was, with no menu.
    expect(await screen.findByTestId('sign-in-to-comment')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Edit your comment' })).toBeNull();
    expect(screen.getByTestId('comment')).toHaveTextContent('The crust');
    expect(screen.queryByTestId('comment-menu')).toBeNull();
    expect(screen.queryByTestId('comment-form-error')).toBeNull();
  });

  it('Replies_answering_409_turn_the_tab_off', async () => {
    const api = fakeApi();
    api.on(COMMENTS, json(page([comment('c1', { replies: 3 })])));
    api.on(REPLIES, problem(409, { type: 'urn:newstore:problem:comments-off', title: 'Comments are turned off.' }));
    const { user } = open();

    await user.click(await screen.findByTestId('replies-toggle'));

    // Any call's 409 `comments-off` turns the tab off, a read's too (the plan's B2).
    expect(await screen.findByTestId('comments-off')).toBeInTheDocument();
    expect(screen.queryByTestId('comment')).toBeNull();
  });
});
