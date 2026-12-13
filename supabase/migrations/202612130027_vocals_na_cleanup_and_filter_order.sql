-- Migration 027: Permanently remove `N/A` from Vocals filter/taxonomies/tracks,
-- and normalize contiguous `sort_order` per content_type in `public.filter_sections`.
-- Strictly additive & non-destructive.

-- 1. Remove any `N/A` entries stored in tracks.custom_filters->custom_vocal_gender
update public.tracks
set custom_filters = custom_filters - 'custom_vocal_gender'
where coalesce(custom_filters->>'custom_vocal_gender', '') ~* '^n/?a$';

-- 2. Strip any `N/A` option from filter_sections `custom_vocal_gender` without re-adding deleted options
do $$
declare
  v_clean_vocals jsonb;
  v_tax jsonb;
  v_vg jsonb;
begin
  select coalesce(
    (
      select jsonb_agg(val)
      from jsonb_array_elements_text(options) as val
      where val !~* '^n/?a$'
    ),
    '[]'::jsonb
  )
  into v_clean_vocals
  from public.filter_sections
  where content_type = 'music' and key = 'custom_vocal_gender'
  limit 1;

  if v_clean_vocals is not null then
    update public.filter_sections
    set options = v_clean_vocals,
        updated_at = now()
    where content_type = 'music' and key = 'custom_vocal_gender';
  end if;

  -- Clean app_config.taxonomies->vocalGenders
  select coalesce(taxonomies, '{}'::jsonb)
  into v_tax
  from public.app_config
  where id = 'global'
  limit 1;

  if v_tax is not null and v_tax <> '{}'::jsonb and jsonb_typeof(v_tax->'vocalGenders') = 'array' then
    select coalesce(
      (
        select jsonb_agg(val)
        from jsonb_array_elements_text(v_tax->'vocalGenders') as val
        where val !~* '^n/?a$'
      ),
      '[]'::jsonb
    )
    into v_vg;

    update public.app_config
    set taxonomies = jsonb_set(v_tax, '{vocalGenders}', v_vg, true),
        updated_at = now()
    where id = 'global';
  end if;
end;
$$;

-- 3. Normalize contiguous 1-based sort_order per content_type (eliminates ties like sort_order = 8)
with ranked as (
  select
    id,
    row_number() over (
      partition by content_type
      order by sort_order asc, created_at asc, id asc
    ) as new_order
  from public.filter_sections
)
update public.filter_sections fs
set sort_order = ranked.new_order,
    updated_at = now()
from ranked
where fs.id = ranked.id
  and fs.sort_order is distinct from ranked.new_order;
