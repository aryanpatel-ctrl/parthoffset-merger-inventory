import { OperationCatalogue, OperationKind } from '../../masters/domain/operations';
import { TOOL_KINDS, ToolKind } from '../../masters/domain/production-masters';

/** The tool each preparation step makes (die drawing: the offset die; foils and emboss: their blocks; plates: per job) */
const STEP_TOOLS: Record<string, ToolKind> = { printing_plate: 'printing_plate', coating_plate: 'coating_plate', die_drawing: 'offset_die', foils: 'foils_block', emboss: 'emboss_block' };

/**
 * The reusable tools a job's steps need (blueprint: tooling is a production resource, checked for readiness, never a
 * material quantity and never bought by MRP). Read from the steps that make each tool, so there is one link to keep: an
 * operation names its process steps (OPERATION_KINDS.tools), and a step names the tool it makes (STEP_TOOLS):
 * Die-cut → Die Drawing → offset die, Emboss → emboss block, Foil stamping → foils block. Plates are made per job and
 * have no tool master
 */
export const toolKindsOf = (operation: OperationKind, kinds: OperationCatalogue): ToolKind[] => [...new Set(kinds.def(operation).tools
  .map((step): ToolKind | null => (step in STEP_TOOLS ? STEP_TOOLS[step] : step in TOOL_KINDS ? step as ToolKind : null))
  .filter((t): t is ToolKind => t !== null))];

/** A tool in the master, as the Job Sheet shows it */
export interface ToolHeld { id: string; kind: ToolKind; code: string; name: string; ups: number | null; artworkNumber: string | null }

export interface ToolNeed {
  kind: ToolKind;
  label: string;
  /** The steps that use it */
  for: string[];
  /** Its active tools in the master for this product or design */
  tools: ToolHeld[];
  ready: boolean;
}

/** Each tool kind the steps need, with what the master holds of it; and the product's other tools, which this process doesn't ask */
export const toolPicture = (operations: OperationKind[], held: ToolHeld[], catalogue: OperationCatalogue) => {
  const kinds = new Map<ToolKind, string[]>();
  for (const op of operations) for (const kind of toolKindsOf(op, catalogue)) kinds.set(kind, [...(kinds.get(kind) ?? []), catalogue.label(op)]);
  const needs: ToolNeed[] = [...kinds.entries()].map(([kind, steps]) => {
    const tools = held.filter((t) => t.kind === kind);
    return { kind, label: TOOL_KINDS[kind].label, for: steps, tools, ready: tools.length > 0 };
  });
  return { needs, others: held.filter((t) => !kinds.has(t.kind)) };
};

/**
 * What the Job Sheet says about a row's tools. A repeat order should find its tool: none in the master is said, so it is
 * entered or made before the job reaches its step. A new design makes its tool through its step, so nothing is said.
 * Words only: the step's own readiness stops Release, never this
 */
export const toolWarnings = (row: string, needs: ToolNeed[], repeat: boolean): string[] => (repeat
  ? needs.filter((n) => !n.ready).map((n) => `${row}: a repeat order, and no active ${n.label.toLowerCase()} for this product or design is in the Tool master (${n.for.join(', ')}). Enter the one you have, or its step makes a new one`)
  : []);
