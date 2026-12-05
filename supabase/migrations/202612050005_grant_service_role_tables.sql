-- Migration 005: Ensure Edge Functions (service_role) have table/sequence/function privileges in public schema
grant usage on schema public to service_role;
grant all privileges on all tables in schema public to service_role;
grant all privileges on all sequences in schema public to service_role;
grant all privileges on all functions in schema public to service_role;
