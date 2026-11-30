// A late event from an earlier task must never update a later collection.
export function belongsToDownloadRequest(progress, requestId) {
  return Boolean(requestId) && (progress?.requestId || progress?.jobId) === requestId;
}
