-- Every way to reach a person, each in its own column. whatsapp/phone (0028), tiktok_handle and
-- youtube_handle (0030) already exist; Facebook was the one channel without a home.
alter table accounts add column if not exists facebook_url text;
