/** A Process Option that says there is none ("No", "None", "N/A", "Nil", "-"): chosen, it asks nothing. No database */
export const saysNone = (name: string): boolean => /^(no|none|nil|n\/?a|-+)$/i.test(name.trim());
