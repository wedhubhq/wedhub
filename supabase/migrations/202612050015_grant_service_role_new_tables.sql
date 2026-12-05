-- Migration 015: Ensure service_role has privileges on tables added in migrations 011 and 012
-- (playlist_items, feedback, coupon_redemptions, coupon_redemption_attempts) and future public tables.

grant usage on schema public to service_role;
grant all privileges on all tables in schema public to service_role;
grant all privileges on all sequences in schema public to service_role;
grant all privileges on all functions in schema public to service_role;

alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;
alter default privileges in schema public grant all on functions to service_role;
