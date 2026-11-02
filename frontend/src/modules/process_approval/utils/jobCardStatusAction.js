// What the Job Card form still has to do about its Job Card Status once the card is saved

/**
 * The status action after a save: "verify" (Verify Stock with the form's rows and remarks), "complete", or null.
 * A status change the save already applied is never run again: the current app's server applies an edit's change within
 * the save (a second Complete answered "This Job Card is already complete", reported 2026-11-02), the platform completes
 * on the save but leaves stock statuses to Verify Stock, and a new card is always saved pending.
 * @param {{ before: string, after: string, savedStatus?: string, stockDetailsChanged: boolean, canVerifyStock: boolean }} s
 *   before / after: the status when the form opened / as picked; savedStatus: the saved card's status (the save's answer);
 *   stockDetailsChanged: the shortfall rows or the remarks differ from when the form opened
 * @returns {"verify"|"complete"|null}
 * @throws a status taken back to pending / draft after stock verification
 */
export const statusActionAfterSave = ({ before = "pending", after = "pending", savedStatus, stockDetailsChanged = false, canVerifyStock = false }) => {
  const appliedBySave = after !== before && savedStatus === after;
  if (after === "stock_available" || after === "stock_shortfall") {
    // Only the rows or the remarks changed (the save keeps them only with a status change): Verify Stock saves them
    return (after !== before || stockDetailsChanged) && canVerifyStock && !appliedBySave ? "verify" : null;
  }
  if (after === "complete" && before !== "complete") return appliedBySave ? null : "complete";
  if (after !== before) throw new Error(`Status cannot change from "${before}" back to "${after}" after stock verification.`);
  return null;
};
