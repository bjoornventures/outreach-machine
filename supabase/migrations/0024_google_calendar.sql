-- Google Calendar as a source of booked calls.
--
-- The Cal.com sync (0016) only ever saw Cal.com. Every Zoom invite Adam creates straight in Google
-- Calendar — which is most of them, including all three Clientco reschedules — was invisible, so the
-- board kept showing a call that had already happened while the real one sat ten days later in a
-- calendar nothing read.
--
-- `google_event_id` makes the sync idempotent the way `calcom_booking_uid` does: a rescheduled event
-- keeps its id, so a moved call updates the row instead of racing with the Cal.com fields.

alter table accounts add column if not exists google_event_id text;
