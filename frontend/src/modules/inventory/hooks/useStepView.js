import { useCallback, useEffect, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import {
  STEP_PARAM, parseStepParam, resolveViewStep, isStepClickable, isPastStep,
} from "../utils/stepView.js";

/**
 * Viewing an earlier step of an inventory document (user decision 2026-10-16: clickable steps everywhere).
 *
 * The viewed step lives in the URL as ?step=<n> (pushed, so the browser / phone Back button goes back to the
 * step viewed before). In a popup (`local`, the list's view dialog) it is kept in state instead, because the
 * URL belongs to the list.
 *
 * Clicking a finished step: while editing with unsaved changes, `pendingStep` is set and the page's StepBar
 * asks "Discard changes?"; on Discard (or at once when nothing changed) onDiscard() resets the form and the
 * read-only view opens at that step: on `viewPath` (the document's view route) when given, else on the same
 * route (the page reads ?step and shows itself read-only). "Back to current step" removes the param, or goes
 * back to the route the user was editing on.
 *
 * @param {Object} o
 * @param {number} o.currentStep - step the document is at (one past the last step when every step is done)
 * @param {number} [o.maxStep] - number of steps drawn
 * @param {number} [o.reachedStep] - cancelled documents: last step reached before the cancel
 * @param {boolean} [o.isCancelled]
 * @param {boolean} [o.isCreate] - create page (no document): nothing is clickable
 * @param {boolean} [o.loaded] - the document has loaded (until then ?step is trusted as is)
 * @param {boolean} [o.isDirty] - unsaved changes in the form
 * @param {Function} [o.onDiscard] - reset the form to what was loaded
 * @param {string} [o.viewPath] - pathname of the read-only view (default: the current route)
 * @param {boolean} [o.local] - popup: keep the step in state, not in the URL
 */
export default function useStepView({
  currentStep = 1,
  maxStep = Infinity,
  reachedStep = 0,
  isCancelled = false,
  isCreate = false,
  loaded = true,
  isDirty = false,
  onDiscard,
  viewPath,
  local = false,
}) {
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const [localStep, setLocalStep] = useState(null);
  const [pendingStep, setPendingStep] = useState(null);

  const rules = { currentStep, maxStep, reachedStep, isCancelled, isCreate };
  const requested = local ? localStep : parseStepParam(searchParams.get(STEP_PARAM));
  const viewStep = resolveViewStep(requested, { ...rules, loaded });
  const hasParam = !local && searchParams.has(STEP_PARAM);

  // ?step that is not a past step (current, not reached, junk): drop it once the document is known
  useEffect(() => {
    if (!hasParam || !loaded || viewStep !== null) return;
    const next = new URLSearchParams(searchParams);
    next.delete(STEP_PARAM);
    const search = next.toString();
    navigate({ pathname: location.pathname, search: search ? `?${search}` : "" }, { replace: true, state: location.state });
  }, [hasParam, loaded, viewStep, searchParams, location.pathname, location.state, navigate]);

  const open = useCallback((step) => {
    if (local) {
      setLocalStep(step);
      return;
    }
    const target = viewPath || location.pathname;
    const samePath = target === location.pathname;
    const next = new URLSearchParams(samePath ? searchParams : "");
    next.set(STEP_PARAM, String(step));
    // Leaving the edit route for the view route: remember it, so "Back to current step" returns there
    const current = new URLSearchParams(searchParams);
    current.delete(STEP_PARAM);
    const here = `${location.pathname}${current.toString() ? `?${current}` : ""}`;
    const returnTo = location.state?.stepReturnTo || (samePath ? undefined : here);
    navigate(
      { pathname: target, search: `?${next}` },
      { state: returnTo ? { ...(location.state || {}), stepReturnTo: returnTo } : location.state },
    );
  }, [local, viewPath, location.pathname, location.state, searchParams, navigate]);

  const backToCurrent = useCallback(() => {
    setPendingStep(null);
    if (local) {
      setLocalStep(null);
      return;
    }
    const returnTo = location.state?.stepReturnTo;
    if (returnTo) {
      const { stepReturnTo: _drop, ...rest } = location.state;
      navigate(returnTo, { state: Object.keys(rest).length ? rest : null });
      return;
    }
    const next = new URLSearchParams(searchParams);
    next.delete(STEP_PARAM);
    const search = next.toString();
    navigate({ pathname: location.pathname, search: search ? `?${search}` : "" }, { state: location.state });
  }, [local, location.pathname, location.state, searchParams, navigate]);

  const onStepClick = useCallback((stepOrNumber) => {
    const step = typeof stepOrNumber === "object" && stepOrNumber ? stepOrNumber.step : Number(stepOrNumber);
    if (!isStepClickable(step, rules)) return;
    // The current step: back to what the document is doing now
    if (!isPastStep(step, rules)) {
      if (viewStep !== null) backToCurrent();
      return;
    }
    if (step === viewStep) return;
    if (isDirty && viewStep === null) {
      setPendingStep(step);
      return;
    }
    open(step);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentStep, maxStep, reachedStep, isCancelled, isCreate, viewStep, isDirty, open, backToCurrent]);

  const confirmDiscard = useCallback(() => {
    const step = pendingStep;
    setPendingStep(null);
    if (step === null) return;
    onDiscard?.();
    open(step);
  }, [pendingStep, onDiscard, open]);

  const cancelDiscard = useCallback(() => setPendingStep(null), []);

  const isClickable = useCallback(
    (step) => isStepClickable(step, rules),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [currentStep, maxStep, reachedStep, isCancelled, isCreate],
  );

  return {
    viewStep,
    isViewingPast: viewStep !== null,
    currentStep,
    reachedStep,
    isCancelled,
    onStepClick,
    backToCurrent,
    isClickable,
    pendingStep,
    confirmDiscard,
    cancelDiscard,
  };
}
