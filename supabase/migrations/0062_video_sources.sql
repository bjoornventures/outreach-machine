-- 0062: where a person's clip can come from (30 Oct 2026). Adam: "if you find a TED talk or speech or whatever it is,
-- save that in the database as well, but not as their YouTube, but as the source for video."
--   video_sources  [{ url, title, kind: talk | podcast | interview | video, added_by: sourcer | mac | adam }]
-- youtube_url stays THEIR OWN channel. The clip engine tries these first when they have no channel of their own.
alter table contacts add column if not exists video_sources jsonb not null default '[]'::jsonb;

-- the footage links the sourcer saved in `links` since this morning move over
update contacts c set
  video_sources = (select coalesce(jsonb_agg(jsonb_build_object('url', l->>'url', 'title', '', 'kind', 'talk', 'added_by', 'sourcer')), '[]'::jsonb)
                   from jsonb_array_elements(c.links) l where l->>'label' = 'Talk / episode (footage)'),
  links = (select coalesce(jsonb_agg(l), '[]'::jsonb) from jsonb_array_elements(c.links) l where l->>'label' <> 'Talk / episode (footage)')
where c.links @> '[{"label": "Talk / episode (footage)"}]'::jsonb;
