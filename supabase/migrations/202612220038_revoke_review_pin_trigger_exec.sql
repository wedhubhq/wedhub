-- Revoke direct RPC execute privileges from trigger function public.hash_review_project_pin_fn()
-- Triggers continue executing normally without caller EXECUTE privileges.
revoke all on function public.hash_review_project_pin_fn() from public, anon, authenticated;
