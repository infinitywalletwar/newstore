import { Link } from 'react-router';
import { buttonClass } from '../../ui/Button';
import { SubscriptionsIcon } from '../../ui/icons';
import { PageHeader } from '../../ui/PageHeader';
import { EmptyState } from '../../ui/States';

/**
 * `/feed/subscriptions`, signed in only: the new videos of the channels the viewer follows. A stub until the feed
 * itself arrives (Phase 8a, WA4); until then it shows the page's empty state.
 */
export function SubscriptionsPage() {
  return (
    <>
      <title>Subscriptions · newstore</title>
      <PageHeader title="Subscriptions" description="New videos from the channels you follow, newest first." />
      <EmptyState
        icon={<SubscriptionsIcon className="size-6" />}
        title="No new videos here yet."
        description="Subscribe to a channel on one of its videos, and what it publishes next shows here."
        action={
          <Link to="/" className={buttonClass()}>
            Browse videos
          </Link>
        }
      />
    </>
  );
}
