/**
 * Is every ArtWork on a Job Sheet ready? One rule for the Job Sheet list and form (they had five copies of it). The
 * server's rule is the same: an ArtWork is ready when it is approved (and on the revision the sheet was completed on,
 * which the server checks again at Complete and Job Card).
 */
export const isApprovedArtworkStatus = (value) => {
  const status = String(value || "").trim().toLowerCase();
  return status === "approved" || status === "complete" || status === "completed";
};

/** Approved: it may go on a complete sheet */
export const isArtworkReady = (aw) => isApprovedArtworkStatus(aw?.artWorkStatus);

/** Sent to the client and not decided yet (nor marked final by us) */
export const isArtworkAwaitingClient = (aw) => {
  const sent = aw?.sendForApproval?.status === "yes" || aw?.sendForApprovalStatus === "yes"
    || aw?.correctionRequire === "yes" || aw?.correctionInformation?.correctionRequire === "yes";
  const final = aw?.markAsFinalRevision === true || aw?.correctionInformation?.markAsFinalRevision === true || isArtworkReady(aw);
  return sent && !final;
};

/** A sheet's ArtWorks: how many, how many ready, all ready, any waiting for the client */
export const artworkReadiness = (details) => {
  const list = Array.isArray(details) ? details : [];
  const ready = list.filter(isArtworkReady).length;
  return { total: list.length, ready, allReady: list.length > 0 && ready === list.length, awaitingClient: list.some(isArtworkAwaitingClient) };
};
