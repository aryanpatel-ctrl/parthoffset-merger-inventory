import { DomainError } from '../domain-error';

/**
 * Approval rules (domain: no database). A rule applies to a document when its scope covers the document's company /
 * plant and its amount band holds the document's amount (min ≤ amount < max; open ends allowed). The most specific
 * rule wins: plant before company before tenant, then the narrower band, then the newest.
 */
export interface ApprovalStep {
  label: string;
  /** Who may decide this step: the holders of this permission for the document's company and plant */
  permission: string;
}

export interface RuleCandidate {
  id: string;
  companyId: string | null;
  plantId: string | null;
  minAmount: number | null;
  maxAmount: number | null;
  steps: ApprovalStep[];
  createdAt: Date;
}

/**
 * A rule's steps: 1 to 10; none only for a band with an upper amount (`bounded`): documents below it need no approval
 * (SAP: a release strategy that releases at once below a value; the current app's adjustment_approval_threshold)
 */
export const validateSteps = (steps: unknown, { bounded = false }: { bounded?: boolean } = {}): ApprovalStep[] => {
  if (bounded && Array.isArray(steps) && steps.length === 0) return [];
  if (!Array.isArray(steps) || steps.length === 0 || steps.length > 10) throw new DomainError(bounded ? 'An approval rule needs 0 to 10 steps' : 'An approval rule needs 1 to 10 steps (no steps only for an amount band with an upper amount)', 422);
  return steps.map((s, i) => {
    const step = s as Partial<ApprovalStep>;
    if (typeof step?.label !== 'string' || typeof step?.permission !== 'string' || !step.label.trim() || !step.permission.trim()) throw new DomainError(`Step ${i + 1} needs a label and a permission`, 422);
    return { label: step.label.trim(), permission: step.permission.trim() };
  });
};

/**
 * The document types whose screens decide only an approval's last step (MrService.review refuses the earlier ones, and
 * no screen decides them): a longer rule would leave them waiting for good. Requisitions take their steps with phase 10
 */
export const ONE_STEP_TYPES = ['MR', 'PRQ'];
export const assertDecidable = (docType: string, steps: ApprovalStep[]): void => {
  if (ONE_STEP_TYPES.includes(docType) && steps.length > 1) throw new DomainError('An MR takes one approval step: the MR screens can\'t decide a second one, so MRs would stay waiting', 422);
};

export const validateBand = (min: number | null, max: number | null): void => {
  if (min !== null && min < 0) throw new DomainError('The amount band can\'t start below 0', 422);
  if (min !== null && max !== null && max <= min) throw new DomainError('The band\'s upper amount must be above its lower amount', 422);
};

/** One end of a rule's band as it comes from a form: a number, or none (empty: no limit) */
export const bandAmount = (value: unknown, what: string): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const amount = Number(value);
  if (!Number.isFinite(amount) || Math.abs(amount) >= 1e16) throw new DomainError(`${what} must be a number`, 422);
  return amount;
};

/** Every step's right is one the platform knows (the catalogue is the users module's: the caller passes its check) */
export const validateRights = (steps: ApprovalStep[], knownRight: (right: string) => boolean): void => {
  steps.forEach((s, i) => {
    if (!knownRight(s.permission)) throw new DomainError(`Step ${i + 1}: ${s.permission} is not a right of the platform`, 422);
  });
};

const inBand = (r: RuleCandidate, amount: number | null): boolean => {
  if (r.minAmount === null && r.maxAmount === null) return true;
  if (amount === null) return false;
  return (r.minAmount === null || amount >= r.minAmount) && (r.maxAmount === null || amount < r.maxAmount);
};

const bounds = (r: RuleCandidate): number => (r.minAmount === null ? 0 : 1) + (r.maxAmount === null ? 0 : 1);
const width = (r: RuleCandidate): number => (r.minAmount === null || r.maxAmount === null ? Number.POSITIVE_INFINITY : r.maxAmount - r.minAmount);

export const pickRule = (rules: RuleCandidate[], doc: { companyId: string; plantId: string | null; amount: number | null }): RuleCandidate | null => {
  const matching = rules.filter((r) => (r.companyId === null || r.companyId === doc.companyId)
    && (r.plantId === null || r.plantId === doc.plantId)
    && inBand(r, doc.amount));
  const specificity = (r: RuleCandidate) => (r.plantId ? 2 : r.companyId ? 1 : 0);
  const narrower = (a: RuleCandidate, b: RuleCandidate) => (width(a) === width(b) ? 0 : width(a) < width(b) ? -1 : 1);
  matching.sort((a, b) => specificity(b) - specificity(a)
    || bounds(b) - bounds(a)
    || narrower(a, b)
    || (b.minAmount ?? -1) - (a.minAmount ?? -1)
    || b.createdAt.getTime() - a.createdAt.getTime());
  return matching[0] ?? null;
};
