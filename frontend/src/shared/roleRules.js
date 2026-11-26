import { usePermission } from "../hooks/usePermission";

/**
 * What a person may do comes from their rights, never from a role's name (owner 2026-11-21). The server marks:
 *   user.isSuperAdmin / role.isSuperAdmin   the system's all-rights role
 *   user.isDesigner                          one who works on ArtWorks (holds artWork_update)
 * and these rights stand for what a role's name used to give:
 *   designer_chooseAny     choose any designer (without it, a designer chooses only themselves)
 *   completedOrder_edit    change a completed SOB or ArtWork
 *   completedStep_edit     change a completed plate, die, foils or emboss step
 */
export const isDesignerUser = (u) => !!u?.isDesigner;

/** The designers a form offers: every designer, or only oneself for a designer who may not choose another */
export const useDesignerChoice = () => {
  const { hasPermission, isSuperAdmin } = usePermission();
  return !!isSuperAdmin || hasPermission("designer_chooseAny");
};

/** May this person change a completed document of this kind ("order": SOB / ArtWork; "step": a process step)? */
export const useMayEditCompleted = (kind) => {
  const { hasPermission, isSuperAdmin } = usePermission();
  return !!isSuperAdmin || hasPermission(kind === "step" ? "completedStep_edit" : "completedOrder_edit");
};
