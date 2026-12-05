-- 0070 (14 Nov 2026): the Gmail thread a Loom follow-up answers in, when it isn't the card's own (Tobias Moss wrote from her own address,
-- Patrik at Company EBCC has his own thread). The Email button then opens that thread and he presses Reply.
alter table loom_followups add column if not exists gmail_thread text;
