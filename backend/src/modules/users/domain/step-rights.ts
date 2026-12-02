import { rightOf } from './permission-catalogue';

/**
 * An approval step's right: on the rights catalogue, and not an "_own" right (that one goes with its step's right, it
 * decides nothing alone). The users module hands it to WorkflowService, so both route families of the approval rules
 * check a rule's steps with it
 */
export const stepRight = (right: string): boolean => {
  const r = rightOf(right);
  return !!r && !r.base;
};
