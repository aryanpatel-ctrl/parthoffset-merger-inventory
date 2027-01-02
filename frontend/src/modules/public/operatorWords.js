/** The operator's phone page in simple English (owner 2026-12-26: English, not Hindi / Gujarati): few, short words */
export const WORDS = {
  hello: "Hello", noWork: "No work now", noWorkSub: "New work will show here", choose: "Which job?",
  make: "To make", soFar: "Done", of: "of", wasted: "Waste", start: "Start", again: "Start again", pause: "Pause", finish: "Finish", help: "Help",
  running: "Running", paused: "Paused", firstTitle: "Check first sheet", ok: "OK", notOk: "Not OK", check: "Check", checkAgain: "Check again",
  whatWrong: "What is wrong?", chooseWhy: "Choose reason", writeWhy: "Write what is wrong",
  photo: "Take photo", photoAgain: "Take photo again", send: "Send", next: "Next", back: "Back", yes: "Yes", no: "No",
  waitQc: "QC is checking the first sheet. Please wait", whyStop: "Why stop?", countNow: "Write how many you made", howGood: "How many good?", howWaste: "How many waste?", howUsed: "How much used?",
  sinceLast: "Since last start", finishAsk: "Is all work finished?", whyLess: "Why less?", leftAsk: "Any material left?", howLeft: "How much left?",
  helpTitle: "What happened?", machine: "Machine problem", needMaterial: "Need material", toolBad: "Plate / die problem", whichMaterial: "Which material?", howMuch: "How much?", whyMore: "Why?", whichTool: "Which one is bad?",
  machineSure: "Has the machine stopped?", told: "Supervisor has been told", sentQc: "Work finished. Sent to QC", saved: "Saved", started: "Work started", firstBad: "Sent to the supervisor", rejectedWait: "First sheet rejected. The supervisor is checking it. Please wait",
  machineDown: "Machine is being repaired. Please wait", toolWait: "Wait for the plate / die", ready: "Ready. Press Start again", countLater: "You will need to write the count again. Supervisor has been told",
  asked: "Material asked. Please wait", approved: "Material approved. Take it from the store", rejected: "Material not approved", given: "Material has come",
  // Make Ready, Production and the count (owner 2026-12-28)
  startReady: "Start Make Ready", readyRuns: "Make Ready", usedReady: "Used in Make Ready", howSheets: "How many sheets?", howPieces: "How many pieces?", there: "there",
  checkTool: "Check", stopReady: "Stop Make Ready", readyDone: "Make Ready done",
  forProduction: "For Production", startProd: "Start Production", prodRuns: "Production", stopProd: "Stop Production", cameOut: "What came out?", good: "Good", sorting: "Sorting", scrap: "Reusable waste", waste: "Waste",
  // Its scrap as two counts (owner 2027-01-01): good for a setting, or for the scrap yard only
  reusable: "Reusable waste", finalScrap: "Final scrap", why: "Why", whichSheets: "Which sheets", from: "From", thisJob: "This job", otherJob: "Another job, same sheet and board", used: "Used", notHere: "Not for this process", reusableFor: "Reusable waste for this Make Ready", made: "Made", count: "Count", qc: "QC", chooseReason: "Choose why",
  got: "Received", totalOf: "Total", missing: "more to count", tooMany: "too many", orders: "sales orders", min: "min", sheetOk: "First sheet OK", sheetWaits: "QC is checking the first sheet",
  holdStop: "This order is on hold. Stop the machine", stopped: "Stopped", holdWait: "Stopped. This order is on hold. Please wait",
  badLink: "This link is closed. Ask the supervisor for a new one", noNet: "No internet. Press again", planned: "Given", onlyLeft: "Only this many left", total: "Total",
};

/** The processes by their code; one the factory added itself shows its own name */
const PROCESSES = {
  sheeting: "Sheet cutting", guillotine: "Cutting", printing: "Printing", coating: "Coating", lamination: "Lamination", spot_uv: "Spot UV", foil: "Foil", emboss: "Emboss",
  die_cut: "Die cutting", blanking: "Blanking", die_cut_emboss: "Die cutting + emboss", stripping: "Stripping", folding: "Folding", pasting: "Pasting", binding: "Binding", packing: "Packing",
};
export const processWord = (j) => PROCESSES[j.operation] || j.process;

/** The check point every process starts with; the factory's own points show as they are written on the QC Check List */
const POINTS = { "output as per the job": "Is it right for this job?" };
export const pointWord = (text) => POINTS[String(text).trim().toLowerCase()] || text;

/** What a job waits for before it can start */
export const WAITS = {
  hold: "This order is on hold. Please wait", dry: "The sheets are still drying. Please wait", before: "The work before this is running. Please wait", material: "Material has not come yet", machine_down: "Machine is being repaired", machine_busy: "Another job is on the machine",
  tool: "Plate / die is not ready", other: "Not ready yet. Ask the supervisor",
};

/** Reasons by their code, with a picture; one the factory added itself shows its own words */
export const REASONS = {
  DAY_OVER: { icon: "🌙", text: "Day over" }, SHIFT_OVER: { icon: "👋", text: "Shift over" }, BREAK: { icon: "☕", text: "Tea / lunch" }, NO_MATERIAL: { icon: "📦", text: "No material" },
  POWER: { icon: "💡", text: "No power" }, NO_TOOL: { icon: "🛠️", text: "Plate / die" }, BREAKDOWN: { icon: "🔧", text: "Machine" }, PAPER_SHORT: { icon: "📄", text: "Paper finished" },
  SPOILED: { icon: "🗑️", text: "Sheets spoiled" }, ORDER_HOLD: { icon: "✋", text: "Order on hold" }, SHORT: { icon: "📉", text: "Got less" }, MORE: { icon: "➕", text: "Need more" }, OTHER: { icon: "❓", text: "Other reason" },
};
export const REASON_ORDER = ["DAY_OVER", "SHIFT_OVER", "BREAK", "NO_MATERIAL", "POWER", "SPOILED", "SHORT", "MORE", "PAPER_SHORT", "OTHER"];
export const reasonWord = (r) => REASONS[r.code] || { icon: "▪️", text: r.label };

const TOOLS = {
  printing_plate: { icon: "🖨️", text: "Plate" }, coating_plate: { icon: "✨", text: "Coating plate" }, die_drawing: { icon: "✂️", text: "Die" },
  foils: { icon: "🥇", text: "Foil block" }, emboss: { icon: "🔲", text: "Emboss block" },
};
export const toolWord = (t) => TOOLS[t.kind] || { icon: "🛠️", text: t.label };
/** An operation's tools in words, with their codes when asked; many of a kind counted: "13 × Emboss block" */
export const toolNames = (tools, codes = false) => [...new Set(tools.map((t) => toolWord(t).text))].map((text) => {
  const own = tools.filter((t) => toolWord(t).text === text);
  return own.length > 2 ? `${own.length} × ${text}` : own.map((t) => `${text}${codes && t.code ? ` ${t.code}` : ""}`).join(", ");
}).join(", ");

const UNITS = [[/^(sheet|sht)/i, "sheets"], [/^(pcs|piece|nos|carton|box)/i, "pcs"], [/^(kg|kilo)/i, "kg"], [/^(lit|ltr)/i, "litre"], [/^(m|mtr|met)/i, "metre"]];
export const unitWord = (u) => UNITS.find(([re]) => re.test(u || ""))?.[1] || u || "";

/** The server's refusals, by their code */
export const REFUSALS = {
  too_many: "More than the sheets given. Count again", number: "Number is not right", wait: "Not ready yet", not_yours: "This job is not yours now", count: "Write the count first", machine_down: "Machine is being repaired. Please wait",
  hold: "This order is on hold. Please wait", tool: "Plate / die is not ready yet", before_open: "The work before this is not finished", asked_already: "You have already asked for this", ask_too_much: "Too much. Write less", left_too_many: "This much cannot be left. Count again",
  nothing_made: "Nothing made yet", material_short: "Material count does not match. Call the supervisor", why_less: "Why less?", photo: "Take the photo again", photo_needed: "Take a photo of the sheet", reason_needed: "Choose the reason", note_needed: "Write what is wrong", rejected: "First sheet rejected. Wait for the supervisor", other: "Not done. Call the supervisor",
};
