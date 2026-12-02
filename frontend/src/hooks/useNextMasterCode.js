/**
 * The code a new master record of this name gets, as the server works it out (GET /<master>/next-code?name=):
 * its prefix (a setting) and its rules are the server's, so a form never keeps a copy of them.
 *
 *   const { code, answer, pending } = useNextMasterCode(categoryService.getNextCode, category.name, { enabled: !id });
 *   code    -> "PARC-TC" ('' when the name gives none, or while the answer is on its way)
 *   answer  -> the server's { code, bare, prefix, usedBy } for the name now typed, or null
 *   pending -> a name is typed and its answer has not come yet
 *
 * fetchFn must be a stable function (a service method), as it is a dependency of the fetch.
 */
import { useEffect, useState } from "react";
import { useDebounce } from "./useDebounce";

export default function useNextMasterCode(fetchFn, name, { enabled = true, delay = 300 } = {}) {
  const typed = String(name || "").trim();
  const asked = useDebounce(typed, delay);
  const [answer, setAnswer] = useState(null);

  useEffect(() => {
    if (!enabled || !asked) {
      setAnswer(null);
      return undefined;
    }
    let live = true;
    fetchFn(asked)
      .then((res) => { if (live) setAnswer({ ...(res?.data || {}), forName: asked }); })
      .catch(() => { if (live) setAnswer(null); });
    return () => { live = false; };
  }, [fetchFn, asked, enabled]);

  // Only the answer for the name now in the box counts (an older one is never shown)
  const current = enabled && answer && answer.forName === typed ? answer : null;
  return { code: current?.code || "", answer: current, pending: enabled && !!typed && !current };
}
