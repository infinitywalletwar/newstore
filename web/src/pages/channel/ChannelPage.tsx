import { useParams } from 'react-router';
import { FilmIcon } from '../../ui/icons';
import { PageHeader } from '../../ui/PageHeader';
import { EmptyState } from '../../ui/States';

/**
 * A channel and its published videos, newest first, paged as Catalog pages them. A placeholder until the page is built
 * (web/docs/creator-tools.md says what goes here); the route is final. Keep the exported name: src/app/routes.tsx
 * imports it.
 */
export function ChannelPage() {
  const { slug = '' } = useParams();
  return (
    <>
      <title>Channel · newstore</title>
      <PageHeader title="Channel" back={{ to: '/', label: 'Videos' }} />
      <EmptyState
        icon={<FilmIcon className="size-6" />}
        title="This page is being built."
        description={`The videos of the channel ${slug} will be listed here.`}
      />
    </>
  );
}
