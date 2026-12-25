import { PageHeader } from '../../ui/PageHeader';
import { Feed } from './Feed';

/** `/feed/subscriptions`, signed in only: the new videos of the channels the viewer follows. */
export function SubscriptionsPage() {
  return (
    <>
      <title>Subscriptions · newstore</title>
      <PageHeader title="Subscriptions" description="New videos from the channels you follow, newest first." />
      <Feed />
    </>
  );
}
