import { useMutation, useQueryClient, type InfiniteData, type QueryClient } from '@tanstack/react-query';
import { isStatus } from '../../../api/http';
import type { Comment, CommentsPage, RepliesPage } from '../../../api/models';
import { fieldErrors, isProblem, problemTitle } from '../../../api/problem';
import { commentsKey, queries } from '../../../api/queries';

type Page = { items: Comment[] };

/** The list already has the comment: a read that reached Community after the write brought it. */
const holds = (pages: Page[], id: string) => pages.some((page) => page.items.some((c) => c.id === id));

/**
 * Writes `change` into every page of the cached lists under `queryKey`. A read of them that is on its way is stopped
 * first: it left before the write, so its answer would land after it and undo the write: a posted comment would go
 * until the next read, and a deleted one would come back (the design's anti-goal). TanStack Query's `cancelQueries`
 * puts such a list back as it was before that read. Only lists with data are stopped: a first read stopped would leave
 * its list with nothing and nobody asking again.
 */
async function rewrite<T extends Page>(
  client: QueryClient,
  queryKey: readonly unknown[],
  change: (page: T, index: number, pages: T[]) => T,
) {
  await client.cancelQueries({ queryKey, predicate: (query) => query.state.data !== undefined });
  client.setQueriesData<InfiniteData<T>>({ queryKey }, (data) => data && { ...data, pages: data.pages.map(change) });
}

const drop =
  (id: string) =>
  <T extends Page>(page: T): T => ({ ...page, items: page.items.filter((c) => c.id !== id) });

/** One reply more or fewer under `parentId`: its count in every order of the video's list, and the video's total. */
function moveReplies(client: QueryClient, videoId: string, parentId: string, by: 1 | -1) {
  return rewrite<CommentsPage>(client, commentsKey(videoId), (page) => ({
    ...page,
    total: page.total + by,
    items: page.items.map((c) => (c.id === parentId ? { ...c, replies: c.replies + by } : c)),
  }));
}

/**
 * What a write puts into the cache, from the server's answer: every order of the video's list (the count in the tab's
 * label is the latest page's `total`, so every page moves) and a thread's replies. Nothing is read again.
 */
export const commentCache = {
  /**
   * The 201's body: a top comment first in the list; a reply at the end of what is read of its thread. A list that
   * already has it (a read answered between Community's commit and the 201) counts it already, so it stays as it is.
   */
  async posted(client: QueryClient, comment: Comment) {
    const { videoId, parentId } = comment;
    if (parentId === null) {
      await rewrite<CommentsPage>(client, commentsKey(videoId), (page, index, pages) =>
        holds(pages, comment.id)
          ? page
          : { ...page, total: page.total + 1, items: index === 0 ? [comment, ...page.items] : page.items },
      );
      return;
    }
    await moveReplies(client, videoId, parentId, 1);
    // A thread never opened is read first, so the reply goes after its first page instead of standing for it. If that
    // read fails, the thread shows its own notice when it opens, and Try again brings the reply.
    const thread = queries.replies(parentId);
    await client.infiniteQuery({ ...thread, staleTime: 'static' }).catch(() => undefined);
    await rewrite<RepliesPage>(client, thread.queryKey, (page, index, pages) =>
      index === pages.length - 1 && !holds(pages, comment.id) ? { ...page, items: [...page.items, comment] } : page,
    );
  },

  /** The 200's body of an edit, in the comment's place. */
  edited: (client: QueryClient, comment: Comment) =>
    rewrite(
      client,
      comment.parentId === null ? commentsKey(comment.videoId) : queries.replies(comment.parentId).queryKey,
      (page) => ({ ...page, items: page.items.map((c) => (c.id === comment.id ? comment : c)) }),
    ),

  /** Gone at once: a top comment with its replies off the count (Community hides them with it), or a reply. */
  async deleted(client: QueryClient, comment: Comment) {
    if (comment.parentId === null) {
      await rewrite<CommentsPage>(client, commentsKey(comment.videoId), (page) => ({
        ...drop(comment.id)(page),
        total: page.total - 1 - comment.replies,
      }));
      return;
    }
    await rewrite(client, queries.replies(comment.parentId).queryKey, drop(comment.id));
    await moveReplies(client, comment.videoId, comment.parentId, -1);
  },

  /** The creator turned comments off since the list was read: every order of it says so, and the tab shows it. */
  turnedOff: (client: QueryClient, videoId: string) =>
    rewrite<CommentsPage>(client, commentsKey(videoId), (page) => ({ ...page, commentsEnabled: false })),
};

/**
 * A write of a comment: a post, a reply, an edit or a delete. `sent` puts the answer into the cache (`commentCache`),
 * and the write stays pending until it has, so its button stays busy until the page shows the result. A 409
 * `comments-off` from any of them turns the whole tab off.
 *
 * `failure` is what to show: a validation problem's message for the text, or the problem's title (the gateway's 429
 * among them). A 401 has none, as 8a's like has none: the session store has signed the viewer out, the new comment's
 * form gives way to its sign-in, and a reply's form closes, so Reply starts the sign-in.
 */
export function useCommentWrite<T, R>(
  videoId: string,
  send: (variables: T) => Promise<R>,
  sent: (answer: R) => unknown,
) {
  const client = useQueryClient();
  const write = useMutation({
    mutationFn: send,
    onSuccess: (answer) => sent(answer),
    onError: (error) => (isProblem(error, 'comments-off') ? commentCache.turnedOff(client, videoId) : undefined),
  });
  const { error } = write;
  const failure = write.isError && !isStatus(error, 401) ? (fieldErrors(error)['text'] ?? problemTitle(error)) : null;
  return { write, failure, textRefused: fieldErrors(error)['text'] !== undefined };
}
