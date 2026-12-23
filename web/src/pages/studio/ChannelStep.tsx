import { Field, Input, Textarea } from '../../ui/Field';
import { Notice } from '../../ui/Notice';
import type { ChannelErrors } from './channel';

/** What the creator has typed for their channel. */
export interface ChannelDraft {
  name: string;
  slug: string;
  description: string;
  /** The creator typed in the slug field: the name no longer suggests one. */
  slugEdited: boolean;
}

export const EMPTY_CHANNEL: ChannelDraft = { name: '', slug: '', description: '', slugEdited: false };

export interface ChannelStepProps {
  draft: ChannelDraft;
  onName: (name: string) => void;
  onSlug: (slug: string) => void;
  onDescription: (description: string) => void;
  errors: ChannelErrors;
  /** The channel or the video is on its way: the text stays as it was sent. */
  busy: boolean;
  /**
   * The channel's name takes the focus when the step appears: true when a click on Create video brought it. Not when
   * the studio's first read brought it, because the creator may already be typing in the video's title.
   */
  focusName: boolean;
}

/**
 * "Open your channel": the fields of Catalog's `CreateChannelRequest`, shown inside the video form when the creator has
 * no channel: `GET /api/me/channel` said `no-channel`, or Catalog refused the video with it. A `<fieldset>` named by its
 * `<legend>` groups the channel's fields apart from the video's; the form's submit button opens the channel and then
 * creates the video.
 */
export function ChannelStep({ draft, onName, onSlug, onDescription, errors, busy, focusName }: ChannelStepProps) {
  return (
    <div className="animate-fade-in rounded-md border border-line-strong/60 bg-raised/60 p-4">
      <fieldset data-testid="channel-step" aria-describedby="channel-step-why" className="flex flex-col gap-4">
        <legend className="mb-1 text-base font-semibold text-ink">Open your channel</legend>
        <p id="channel-step-why" className="text-sm text-ink-muted">
          Every video belongs to a channel, and you have none yet. Open yours once; the video above is created right
          after.
        </p>
        <Field label="Channel name" error={errors.name}>
          {(control) => (
            <Input
              {...control}
              data-testid="channel-name"
              value={draft.name}
              onChange={(event) => onName(event.target.value)}
              readOnly={busy}
              maxLength={80}
              autoComplete="off"
              // After a refused Create video, the next thing to do is this field.
              autoFocus={focusName}
            />
          )}
        </Field>
        <Field
          label="Slug"
          hint="Your channel's address: 3 to 40 lower-case letters, digits and hyphens."
          error={errors.slug}
        >
          {(control) => (
            <Input
              {...control}
              data-testid="channel-slug"
              value={draft.slug}
              onChange={(event) => onSlug(event.target.value)}
              readOnly={busy}
              maxLength={40}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
            />
          )}
        </Field>
        <Field label="Channel description" hint="Optional.">
          {(control) => (
            <Textarea
              {...control}
              data-testid="channel-description"
              value={draft.description}
              onChange={(event) => onDescription(event.target.value)}
              readOnly={busy}
              rows={2}
            />
          )}
        </Field>
        {errors.step && (
          <Notice tone="danger" data-testid="channel-error">
            {errors.step}
          </Notice>
        )}
      </fieldset>
    </div>
  );
}
