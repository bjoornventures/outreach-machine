-- 0055: the CRM's sections (29 Oct 2026). Adam: "they go into the CRM and here they are categorized
-- into different sections … people I've met in person. Then it would be Emil, Clientone, Mantum and
-- then just ordinary outreach people I've had calls with … so I know how warm they are."
--
--   crm_group  in_person | warm | outreach | dream100 — null = derived (lib/crm.ts groupOf) until Adam
--              moves the person by hand from the CRM.

alter table contacts add column if not exists crm_group text
  check (crm_group is null or crm_group in ('in_person', 'warm', 'outreach', 'dream100'));
