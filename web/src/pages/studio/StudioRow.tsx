import type { ReactNode } from 'react';
import { Link } from 'react-router';
import type { MyVideo, UploadSummary } from '../../api/models';
import { Button, buttonClass } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { cx } from '../../ui/cx';
import { formatBytes, formatDate, formatRelative } from '../../ui/format';
import { DiscIcon, PlayIcon, RefreshIcon, UploadIcon } from '../../ui/icons';
import { Notice } from '../../ui/Notice';
import { ProgressBar } from '../../ui/ProgressBar';
import { Skeleton } from '../../ui/Skeleton';
import { StatusChip, UPLOAD_STATUS } from '../../ui/StatusChip';
import { VideoCover } from '../../ui/VideoCover';
import type { RowStatus } from './filters';
import { failureReason } from './messages';
import { VIDEO_ACCEPT } from './uploader';
import type { RowRun } from './useUploadRuns';

export interface StudioRowProps {
  video: MyVideo;
  /** The video's latest upload, if it has one. */
  upload: UploadSummary | undefined;
  /** The row's one status (`rowStatus`): the same one the filter and the counts use. */
  status: RowStatus;
  /** This page's run for the video, its error and its cancel. */
  run: RowRun | undefined;
  onUpload: (file: File) => void;
  onResume: (upload: UploadSummary, file: File) => void;
  onCancel: (upload: UploadSummary) => void;
}

/**
 * One video of the studio: its cover, its title and status, a line on what is happening, and what the creator can do
 * now. While a run is on its way here, the row offers no file at all: a second upload cannot start.
 *
 * The title leads to the video's own page in the studio, `/studio/videos/{id}`, where its editions are sold; a published
 * row says so with "Sell copies", to the same page, and offers "Watch", its public page `/videos/{id}`. All are plain
 * links beside the row's controls: a link around the whole row would hold the file inputs and the buttons.
 */
export function StudioRow({ video, upload, status, run, onUpload, onResume, onCancel }: StudioRowProps) {
  const progress = run?.progress;
  const busy = progress !== undefined;
  const { tone, live } = UPLOAD_STATUS[status];
  const manage = `/studio/videos/${video.id}`;
  const published = status === 'Published';
  const takesFile = !busy && (!upload || upload.status === 'Failed' || upload.status === 'Expired');
  const resumable = !busy && upload?.status === 'Uploading' ? upload : undefined;
  // Also while a run is on its way: cancel stops it first, then ends the upload. A new upload is listed as soon as
  // Media has created it (useUploadRuns reads the list again then), so it can be cancelled while it runs too.
  const cancellable = upload?.status === 'Uploading' ? upload : undefined;

  return (
    <li data-testid="studio-row" data-video-id={video.id} className="animate-fade-in">
      <Card className={ROW_GRID}>
        <VideoCover src={video.thumbnailUrl} seed={video.id} className="sm:row-span-2" />
        <div className="min-w-0 self-center">
          <h3 className="text-base leading-snug font-semibold text-ink">
            {/* The padding makes the link 40 px high to the touch; the negative margin keeps the row's layout. */}
            <Link to={manage} data-testid="manage-link" className="group -my-2.5 block rounded-sm py-2.5">
              <span className="line-clamp-2 group-hover:underline group-focus-visible:underline">{video.title}</span>
            </Link>
          </h3>
          <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1">
            {/* A run left over from another visit is not moving: its dot does not pulse. */}
            <StatusChip data-testid="upload-status" tone={tone} live={live && (status !== 'Uploading' || busy)}>
              {status}
            </StatusChip>
            <time dateTime={video.createdAt} title={formatDate(video.createdAt)} className="text-xs text-ink-faint">
              Created {formatRelative(video.createdAt)}
            </time>
          </div>
        </div>
        <div className="col-span-2 min-w-0 sm:col-span-1 sm:col-start-2">
          {progress ? (
            <UploadProgress title={video.title} sent={progress.sent} total={progress.total} />
          ) : (
            <StatusLine upload={upload} />
          )}
        </div>
        {(takesFile || resumable || cancellable || published) && (
          <div className="col-span-2 flex gap-2 *:flex-1 sm:col-span-1 sm:col-start-3 sm:row-span-2 sm:row-start-1 sm:justify-end sm:self-center sm:*:flex-none">
            {takesFile && (
              <FilePicker testId="upload-file" icon={<UploadIcon className="size-4" />} onFile={onUpload}>
                {upload ? 'Upload again' : 'Upload a file'}
              </FilePicker>
            )}
            {resumable && (
              <FilePicker
                testId="resume-file"
                icon={<RefreshIcon className="size-4" />}
                onFile={(file) => onResume(resumable, file)}
              >
                Resume upload
              </FilePicker>
            )}
            {cancellable && (
              <Button
                variant="ghost"
                data-testid="cancel-upload"
                loading={run?.cancelling}
                onClick={() => onCancel(cancellable)}
              >
                Cancel upload
              </Button>
            )}
            {published && (
              // Secondary: the page's one main action is the form's Create video. Named with the title, so a screen
              // reader's list of links says which video each "Sell copies" sells.
              <Link
                to={manage}
                data-testid="sell-link"
                aria-label={`Sell copies of ${video.title}`}
                className={buttonClass()}
              >
                <DiscIcon className="size-4" />
                Sell copies
              </Link>
            )}
            {published && (
              <Link
                to={`/videos/${video.id}`}
                data-testid="view-video-link"
                aria-label={`Watch ${video.title}`}
                className={buttonClass({ variant: 'ghost' })}
              >
                <PlayIcon className="size-4" />
                Watch
              </Link>
            )}
          </div>
        )}
        {run?.error && (
          <Notice tone="danger" data-testid="upload-error" className="col-span-full">
            {run.error}
          </Notice>
        )}
      </Card>
    </li>
  );
}

/**
 * A phone: the cover and the title side by side, then the status line, the actions and an error, each across the row.
 * From `sm` up: the cover, then the title over the status line, then the actions at the end; an error under them all.
 */
const ROW_GRID =
  'grid grid-cols-[6.5rem_minmax(0,1fr)] items-start gap-x-4 gap-y-4 sm:grid-cols-[10rem_minmax(0,1fr)_auto] sm:gap-x-5 sm:gap-y-2';

/** The shape of a `StudioRow`, so the list does not jump when the videos arrive. */
export function StudioRowSkeleton() {
  return (
    <Card className={ROW_GRID}>
      <Skeleton shape="lg" className="aspect-video sm:row-span-2" />
      <div className="flex flex-col gap-2.5 self-center">
        <Skeleton className="h-4 w-3/4" />
        <Skeleton shape="full" className="h-6 w-24" />
      </div>
      <Skeleton className="col-span-2 h-3.5 w-1/2 sm:col-span-1 sm:col-start-2" />
      <Skeleton className="col-span-2 h-10 sm:col-span-1 sm:col-start-3 sm:row-span-2 sm:row-start-1 sm:w-36 sm:self-center" />
    </Card>
  );
}

/** What the upload's status means for the creator, in one line. */
function StatusLine({ upload }: { upload: UploadSummary | undefined }) {
  const muted = 'text-sm text-ink-muted';
  switch (upload?.status) {
    case undefined:
      return <p className={muted}>No file yet. MP4, MOV or WebM.</p>;
    case 'Uploading':
      return (
        <p className={muted}>
          Stopped partway. To go on, choose{' '}
          <span className="inline-block max-w-full font-medium wrap-anywhere text-ink">{upload.fileName}</span> (
          {formatBytes(upload.sizeBytes)}) again.
        </p>
      );
    case 'Processing':
      return <p className={muted}>Converting it for streaming. This line updates by itself.</p>;
    case 'Published':
      return <p className={muted}>Converted and published.</p>;
    case 'Failed':
      return (
        <p data-testid="failure-reason" className="text-sm text-danger">
          {failureReason(upload.failureReason)}
        </p>
      );
    case 'Expired':
      return <p className={muted}>This upload ended before it finished. Upload the file again.</p>;
  }
}

/** The bytes a run here has sent, as a bar and in words. */
function UploadProgress({ title, sent, total }: { title: string; sent: number; total: number }) {
  const percent = total > 0 ? Math.floor((sent / total) * 100) : 0;
  return (
    <div className="flex flex-col gap-2">
      <ProgressBar data-testid="upload-progress" max={total} value={sent} aria-label={`Upload of ${title}`} />
      <p className="tabular flex justify-between gap-4 text-xs text-ink-muted">
        <span>
          {formatBytes(sent)} of {formatBytes(total)}
        </span>
        <span className="font-semibold text-ink">{percent}%</span>
      </p>
      {/* Leaving the page aborts the run (useUploadRuns); the parts on S3 stay for a resume. */}
      <p className="text-xs text-ink-faint">Leaving this page stops the upload. Choose the same file again to go on.</p>
    </div>
  );
}

/**
 * A file input that looks like a button: the `<label>` is the button and the input inside it is visually hidden, but
 * still in the page, focusable, and named by the label's text. The label shows the focus ring when the input has
 * keyboard focus (`has-focus-visible`), as the global ring would on a button.
 */
function FilePicker({
  testId,
  icon,
  onFile,
  children,
}: {
  testId: string;
  icon: ReactNode;
  onFile: (file: File) => void;
  children: ReactNode;
}) {
  return (
    <label
      className={cx(
        buttonClass(),
        'cursor-pointer has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent',
      )}
    >
      {icon}
      {children}
      <input
        type="file"
        accept={VIDEO_ACCEPT}
        data-testid={testId}
        className="sr-only"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) {
            onFile(file);
          }
        }}
      />
    </label>
  );
}
