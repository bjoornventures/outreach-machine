-- 0061: the knowledge base inside the processes (30 Oct 2026). Adam: "incorporate the knowledge base into that as
-- well, because it's knowledge like that that we need to have as rules in the business, like SOPs".
--   knowledge  vault paths (relative to Brain/) of the Knowledge Base pages that belong to the process. The pages stay
--              in the vault (the source of truth Claude updates); the hub reads them through the Mac (/api/local/kb).
alter table processes add column if not exists knowledge jsonb not null default '[]'::jsonb;

update processes set knowledge = '["Adam/Knowledge Base/Outreach.md","Adam/Knowledge Base/Sales.md","Adam/Knowledge Base/Sales Call Playbook.md","Adam/Knowledge Base/Pricing.md","Adam/Knowledge Base/Positioning.md","Alessandro/Knowledge Base/Outreach_Acquisition.md","Alessandro/Knowledge Base/Sales.md","Alessandro/Knowledge Base/Networking.md"]'::jsonb where slug = 'client-acquisition' and knowledge = '[]'::jsonb;
update processes set knowledge = '["Adam/Knowledge Base/Content.md","Adam/Knowledge Base/Story Sequences.md","Alessandro/Knowledge Base/Content_Marketing.md","Alessandro/Knowledge Base/Launches.md"]'::jsonb where slug = 'content-creation' and knowledge = '[]'::jsonb;
update processes set knowledge = '["Adam/Knowledge Base/Positioning.md","Alessandro/Knowledge Base/Business_Strategy.md"]'::jsonb where slug = 'brand-creation' and knowledge = '[]'::jsonb;
update processes set knowledge = '["Adam/Knowledge Base/Client Delivery.md","Adam/Knowledge Base/Decisions.md"]'::jsonb where slug = 'onboarding' and knowledge = '[]'::jsonb;
