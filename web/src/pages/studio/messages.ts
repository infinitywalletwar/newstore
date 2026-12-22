import { ApiError } from '../../api/http';

/** Why the worker failed an upload, by the code Media records, in the creator's words. */
const FAILURE_REASONS: Record<string, string> = {
  unreadable: "The file isn't a video FFmpeg can read",
  'unsupported-format': 'The file format is not supported',
  'no-video-stream': 'The file has no video stream',
  'zero-duration': 'The video has no duration',
  'encode-failed': 'The video could not be converted for streaming. Try another file',
  'timed-out': 'Converting the video took too long. Try a shorter or smaller file',
  'retries-exhausted': 'Storage was unavailable while the video was processed. Upload it again',
  'size-mismatch': 'The uploaded file is not the size you chose. Upload it again',
};

/** A `Failed` upload's reason: the code in words, an unknown code as it is, no code at all as "Processing failed". */
export function failureReason(code: string | null): string {
  return code ? (FAILURE_REASONS[code] ?? code) : 'Processing failed';
}

/** What a run that failed says in its row. */
export function uploadErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    const type = error.problem?.type;
    if (type === 'urn:newstore:problem:upload-lost') {
      return 'Storage lost this upload. It must start over.';
    }
    if (type === 'urn:newstore:problem:storage-unavailable') {
      return 'Storage is not reachable. Try again later.';
    }
  }
  // The uploader writes its own messages for the creator ("Choose the same file you started with") as plain Errors.
  // A subclass (an ApiError, a part S3 refused, fetch's TypeError for a network failure) is not worded for them.
  return error instanceof Error && Object.getPrototypeOf(error) === Error.prototype
    ? error.message
    : 'The upload failed. Try again.';
}
