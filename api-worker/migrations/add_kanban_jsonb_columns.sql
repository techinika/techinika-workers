ALTER TABLE public.opportunities
  ADD COLUMN IF NOT EXISTS kanban_wip_limits jsonb,
  ADD COLUMN IF NOT EXISTS kanban_triggers jsonb;
