-- Stock reservations with an expiry (the architecture flow: stock_reservations … expiry / status). A job line's hold
-- may end on a day: by the setting stock.hold_days from the day it first held, or on the day typed on the line (Extend).
-- After that day the line holds only its own goods, as an unreserved line, unless its job is released or running
ALTER TABLE "mr_lines" ADD COLUMN "hold_until" date;
