-- The WhatsApp group of a supplier / vendor (owner 2026-12-05): when set, its POs and RFQs go to that group (WhatsApp Web, linked
-- by QR code) instead of the number. The group's id (digits, then the group suffix), copied from the WhatsApp popup of the top bar.
ALTER TABLE "suppliers" ADD COLUMN "whatsapp_group_id" text;
