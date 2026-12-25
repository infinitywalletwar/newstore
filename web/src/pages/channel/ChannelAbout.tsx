import { InfoIcon } from '../../ui/icons';
import { EmptyState } from '../../ui/States';

/**
 * The About tab: what the channel is about, in the creator's words, line breaks kept. Catalog sends an empty
 * description when the creator gave none (`ChannelPage.cs`); then the tab says so.
 */
export function ChannelAbout({ description }: { description: string }) {
  return (
    <section aria-labelledby="channel-about-heading">
      <h2 id="channel-about-heading" className="sr-only">
        About
      </h2>
      {description ? (
        <p data-testid="channel-about" className="max-w-2xl text-base whitespace-pre-line text-ink-muted sm:text-lg">
          {description}
        </p>
      ) : (
        <EmptyState icon={<InfoIcon className="size-6" />} title="This channel has no description yet." />
      )}
    </section>
  );
}
