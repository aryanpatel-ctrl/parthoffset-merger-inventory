-- Everyone's notifications (owner 2026-11-30): seeing every user's notifications, and receiving the ones addressed to
-- nobody, is its own right, notification_read_all, checked by its code (was the Super Admin's, by the all-rights flag).
-- Every all-rights role is given it, so nothing changes on the day; any other role gets it on the Roles screen.
UPDATE "roles" SET "permissions" = (SELECT array_agg(DISTINCT p ORDER BY p) FROM unnest("permissions" || ARRAY['notification_read_all']) AS p), "updated_at" = now()
  WHERE "all_rights" AND NOT ('notification_read_all' = ANY("permissions"));
