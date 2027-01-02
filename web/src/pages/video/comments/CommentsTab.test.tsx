import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Author, Comment, CommentsPage, RepliesPage } from '../../../api/models';
import { fakeApi, json, problem } from '../../../test/fake-api';
import { renderPage } from '../../../test/render';
import { VideoTabs } from '../VideoTabs';

const COMMENTS = 'GET /api/videos/v1/comments';
const REPLIES = 'GET /api/comments/c1/replies';
const mira: Author = { id: 'u-mira', name: 'Mira', avatarPath: null, channelSlug: null };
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

/** The tabs of `/videos/v1` at `route`, as the watch page shows them under the description. */
const open = (route = '/videos/v1') => renderPage(<VideoTabs videoId="v1" />, { path: '/videos/:id', route });

/** The `data-comment-id` of every item with `testId`, in the page's order. */
const ids = (testId: 'comment' | 'reply') => screen.queryAllByTestId(testId).map((item) => item.dataset['commentId']);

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
});
