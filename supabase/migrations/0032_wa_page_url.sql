-- The page built for this person, which is the thing step 0 actually sends.
--
-- Deliberately NOT reusing contacts.loom_url: that column belongs to the post-Loom sequence and
-- means "the bare Loom I recorded". The new deliverable is a page with the Loom inside it, and
-- overloading one column with two meanings is how the old board ended up unable to answer
-- "was this sent?" — see the loom_sent flag note in app/api/track/contact/route.ts.
alter table contacts add column if not exists wa_page_url text;
