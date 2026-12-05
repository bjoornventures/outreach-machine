-- 0057: the client-getting process, one row per step (30 Oct 2026). Adam: "outline the entire process of getting
-- clients and have everything in one place visually, so I can go into the different sections and give you feedback,
-- give you examples of how it should be done … I can add things, I can remove things, I can change all in one place."
--
--   key           a step of lib/playbook.ts STEPS (find, qualify, clip, leaks, message, email, send, followups, reply, call)
--   instructions  Adam's rules for the step, read into that step's prompt
--   examples      [{ kind: "good" | "bad", text, note }]
--   sequence      followups only: [{ day, channel, what }]
--   numbers       qualify only: { min_revenue_sek, min_audience }

create table if not exists playbook (
  key          text primary key,
  instructions text not null default '',
  examples     jsonb not null default '[]'::jsonb,
  sequence     jsonb not null default '[]'::jsonb,
  numbers      jsonb not null default '{}'::jsonb,
  updated_at   timestamptz not null default now()
);

alter table playbook enable row level security;
