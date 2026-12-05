-- 0069 (14 Nov 2026): a Loom follow-up can go to someone they sent Adam to (Axel Moss → Folke, Simon Hart → Patrik at Company EBCC),
-- not the addresses on the card. Empty = the card's own addresses (lib/send-links chatLinks).
alter table loom_followups add column if not exists email_to text;
