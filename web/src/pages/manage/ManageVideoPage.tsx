import { useParams } from 'react-router';
import { FilmIcon } from '../../ui/icons';
import { NARROW_PAGE } from '../../ui/layout';
import { PageHeader } from '../../ui/PageHeader';
import { EmptyState } from '../../ui/States';

/**
 * One of the creator's videos, managed: its status and its editions (create, change, end the sale, the sold copies).
 * A placeholder until the page is built (web/docs/creator-tools.md says what goes here); the route and the guard are
 * final. Keep the exported name: src/app/routes.tsx imports it.
 */
export function ManageVideoPage() {
  const { id = '' } = useParams();
  return (
    <div className={NARROW_PAGE}>
      <title>Manage video · newstore</title>
      <PageHeader title="Manage video" back={{ to: '/studio', label: 'Studio' }} />
      <EmptyState
        icon={<FilmIcon className="size-6" />}
        title="This page is being built."
        description={`The editions of video ${id} will be managed here.`}
      />
    </div>
  );
}
