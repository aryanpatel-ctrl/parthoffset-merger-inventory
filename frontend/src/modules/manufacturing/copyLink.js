/** An operator's link put on the clipboard; { copied } says whether the browser let the page copy it */
export const copied = async (link) => {
  try { await navigator.clipboard.writeText(link.url); return { ...link, copied: true }; } catch { return link; }
};
