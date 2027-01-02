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
/** A job with more colours on a side than a press prints in one pass: stop (not placed on it) or allow (run in passes) */
export const COLOURS_OVER_PRESS = 'manufacturing.schedule.colours_over_press';
/** Cards placed on a holiday of the machine's (else the plant's, else the company's) Holiday List: off by default */
export const PLACE_ON_HOLIDAYS = 'manufacturing.schedule.on_holidays';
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
/** A Job Work Order's challan and each receipt against it: documents of their own (0367) */
export const JOB_WORK_CHALLAN = 'JWC';
export const JOB_WORK_RECEIPT = 'JWR';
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
/** Owner 2027-01-01: faulty goods are used as is only with the customer's OK recorded (who agreed, when) */
export const USE_AS_IS_CUSTOMER_OK = 'manufacturing.qc.use_as_is_customer_ok';
/** Owner 2027-01-01: the days an operator's link works from its last send or copy (0: until it is stopped) */
export const OPERATOR_LINK_DAYS = 'manufacturing.floor.operator_link_days';

/** Scrap as stock (0366): the Scrap Note (scrap into the scrap yard) and the Scrap Sale (out of it), their rights */
export const SCRAP_NOTE = 'SCN';
export const SCRAP_SALE = 'SCS';
export const SCRAP_RIGHT = 'scrap_declare';
export const SCRAP_SALE_RIGHT = 'scrap_sell';
/** The item scrap is kept as when none is chosen (none yet: "Paper scrap" in Kg, made once and kept here) */
export const SCRAP_ITEM = 'manufacturing.scrap_item';
/** Owner 2027-01-01: a Make Ready may use the reusable waste of another job on the same sheet and board (off: of its own job only) */
export const REUSABLE_ACROSS_JOBS = 'manufacturing.floor.reusable_across_jobs';
