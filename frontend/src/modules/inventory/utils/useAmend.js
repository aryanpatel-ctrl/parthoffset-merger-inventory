import { useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { useDocMutation, getErrorMessage } from "../../../api/query";
import { useCustomToast } from "../../../hooks/useCustomToast";
import { editUrlOf, returnedDocId } from "./docLifecycle";

/**
 * "Amend" a cancelled document: the server makes a corrected draft copy (<number>-1) and the user is taken
 * to it. The lists / related data are invalidated like any other action on that document type.
 *
 *   const { amend, amending } = useAmend({ docType: "po", amendFn: purchaseOrderService.amend, invalidate: "po" });
 *   <Button onClick={() => amend(po._id)} isLoading={amending}>Amend</Button>
 *
 * @param {string} docType - docLifecycle type ("mr", "po", "grn", "adjustment")
 * @param {Function} amendFn - service.amend (id) => Promise<body>
 * @param {string} invalidate - RELATED key
 * @param {Function} onBeforeNavigate - e.g. close the popup view first
 */
export const useAmend = ({ docType, amendFn, invalidate, onBeforeNavigate }) => {
  const navigate = useNavigate();
  const { showSuccess, showError } = useCustomToast();
  const { run, isPending } = useDocMutation(amendFn, { invalidate });

  const amend = useCallback(
    async (id) => {
      try {
        const response = await run(id);
        const newId = returnedDocId(response);
        showSuccess("Amended", response?.message || "A new draft was created from the cancelled document");
        if (newId) {
          onBeforeNavigate?.();
          navigate(editUrlOf(docType, newId));
        }
        return response;
      } catch (error) {
        showError("Could not amend", getErrorMessage(error, "Amend failed"));
        return null;
      }
    },
    [run, docType, navigate, onBeforeNavigate, showSuccess, showError]
  );

  return { amend, amending: isPending };
};

export default useAmend;
