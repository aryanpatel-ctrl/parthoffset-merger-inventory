/**
 * Authorised operator (owner 2026-12-21, plan.txt step 15: "Authorised operator: Required" before a process starts; the
 * Operator Master's skills and machine eligibility). Domain only: may this person run this process on this machine
 * today? They run the machine (their work centres, on Employees) and hold a skill for the process that has not run out
 */
export interface OperatorFacts { name: string; machineIds: readonly string[]; skills: readonly { operation: string; validUntil: string | null }[] }
export interface OperatorAt { machineId: string | null; machineName: string | null; operation: string; operationLabel: string; today: string }

/** Why the person may not run it, in words (null: they may) */
export const operatorRefusal = (p: OperatorFacts, at: OperatorAt): string | null => {
  if (at.machineId && !p.machineIds.includes(at.machineId)) return `${p.name} doesn't run ${at.machineName ?? 'that machine'} (the machines they run, on Employees)`;
  const skill = p.skills.find((s) => s.operation === at.operation);
  if (!skill) return `${p.name} has no ${at.operationLabel} skill (their skills, on Employees)`;
  if (skill.validUntil && skill.validUntil < at.today) return `${p.name}'s ${at.operationLabel} skill ran out on ${skill.validUntil} (renew it on Employees)`;
  return null;
};
