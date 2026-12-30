/** The Job Plan's document type (manufacturing step 1) and its link from the Job Sheet it plans */
export const JOB_PLAN = 'JP';
export const PLANNED_AS = 'planned_as';

/** How a Job Plan counts losses: the Job Sheet's wastage as one combined allowance (job_sheet), or each step's yield and setup loss (steps) */
export const JOB_PLAN_ALLOWANCE = 'manufacturing.job_plan.allowance';
/** Whether the one who made a Job Plan may approve it (the PDF: no) */
export const MAKER_MAY_APPROVE = 'manufacturing.job_plan.maker_may_approve';
/** The pasting glue's seam figures: bead width (mm), wet glue g/m², glue flap (mm) */
export const GLUE_RATES = 'manufacturing.glue_rates';

/** The Work Order's document type (manufacturing step 2) and its link from the Job Plan it is made from */
export const WORK_ORDER = 'WO';
export const MADE_AS = 'made_as';
/** The standard production days: a work order's material need-by date is proposed as its due date less these (PDF page 4) */
export const STANDARD_PRODUCTION_DAYS = 'manufacturing.standard_production_days';
/** Release (PDF page 8): the tool kinds that must be Ready at release (the rest before their operation starts) */
export const RELEASE_TOOLS = 'manufacturing.release.tools_at_release';
/** Release: the days after the last operation for final inspection and dispatch, before the due date */
export const RELEASE_AFTER_DAYS = 'manufacturing.release.final_days';
/** Release: a finish after the due date only shown (allow) or stops the release (stop) */
export const RELEASE_LATE = 'manufacturing.release.late';
/** When the next operation may start on the floor: once the one before is finished (owner 2026-12-24), or once it has good output */
export const NEXT_STEP_STARTS = 'manufacturing.floor.next_step_starts';
/** Owner 2026-12-25: an operation is placed (and released) once every one before it is finished and its QC passed */
export const PLACE_AFTER_DONE = 'manufacturing.floor.place_after_previous_done';
/**
 * Owner 2026-12-28: every machine step is Make Ready, then Production; sheets go on as Good, Sorting and Scrap; Blanking
 * after the die-cut parts the sales orders. Off: one Start and output entries, the die-cut makes the pieces
 */
export const SHEET_FLOW = 'manufacturing.floor.sheet_flow';
/** Owner 2026-12-25: an operation starts once the floor has its inks, coatings and glue (the floor kept by its Min / Max) */
export const START_WAITS_FOR_FLOOR = 'manufacturing.floor.start_waits_for_floor';
/** The right that releases a work order (PDF approval matrix: the production manager) */
export const RELEASE_RIGHT = 'workOrder_release';
/** The right that runs operations on the shop floor: start, pause and resume, record output, finish, ask floor supply */
export const FLOOR_RIGHT = 'workOrder_floor';
/** The right that records in-process QC (PDF page 12): the first sheet, each lot, the recheck of held or rework */
export const QC_RIGHT = 'workOrder_qc';
/** The job work order's document type (manufacturing step 10; PDF page 13) and the right that makes, sends, receives and closes one */
export const JOB_WORK = 'JWO';
export const JOB_WORK_RIGHT = 'workOrder_jobwork';
/** A machine breakdown's document type (manufacturing step 11; PDF page 14) and the right that records and moves one */
export const DOWNTIME = 'MDT';
export const DOWNTIME_RIGHT = 'workOrder_downtime';
/** Approves extra material above the plan, resolves handover differences (step 12) */
export const EXTRA_RIGHT = 'workOrder_extra_issue';
/** A finished goods receipt's document type (step 13) and the right that receives, completes and closes */
export const FG_RECEIPT = 'FGR';
/** What is decided on finished goods in quarantine: a customer's return, Final QC's rejects (owner 2026-12-26) */
export const FG_DECISION = 'FGM';
export const COMPLETE_RIGHT = 'workOrder_complete';
/** Whether a work order's finished goods wait for Final QC before dispatch (off: they come in usable) */
export const FINAL_QC = 'manufacturing.final_qc';
/** Every process is checked by QC (owner 2026-12-25): its first sheet in house, and each lot it makes, before it goes on */
export const QC_EVERY_PROCESS = 'manufacturing.qc.every_process';
/** Owner 2026-12-25: the first sheet's QC result is given at Start; it starts (its start time) once a first sheet passes */
export const FIRST_SHEET_AT_START = 'manufacturing.qc.first_sheet_at_start';
