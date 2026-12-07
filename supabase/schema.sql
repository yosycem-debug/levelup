-- =====================================================================
--  Yılbaşı Çekilişi — Supabase veritabanı şeması
--  Supabase panelinde: SQL Editor > New query > bu dosyanın tamamını
--  yapıştırıp "Run" deyin. Dosya tekrar çalıştırılabilir.
--
--  GÜVENLİK MODELİ
--  * Tablolara tarayıcıdan (anon / authenticated rolleri) DOĞRUDAN
--    erişim tamamen kapalıdır: RLS açık, hiç policy yok, yetkiler geri alınmış.
--  * Tarayıcı yalnızca aşağıdaki RPC fonksiyonlarını çağırabilir.
--    Fonksiyonlar her çağrıda gizli token'ı doğrular.
--  * Eşleştirme (draw) sunucuda, start_draw() içinde yapılır.
--  * my_assignment() sadece token sahibinin hediye alacağı kişinin
--    ADINI döner. Başka hiçbir eşleşme hiçbir fonksiyondan dönmez;
--    lider dahil kimse tüm listeyi göremez.
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------
--  Tablolar
-- ---------------------------------------------------------------------
create table if not exists public.rooms (
  code          text primary key,
  leader_token  uuid not null,
  budget        text,
  gift_date     date,
  status        text not null default 'open' check (status in ('open', 'drawn')),
  created_at    timestamptz not null default now(),
  drawn_at      timestamptz
);

create table if not exists public.participants (
  id          uuid primary key default gen_random_uuid(),
  room_code   text not null references public.rooms(code) on delete cascade,
  name        text not null,
  token       uuid not null unique default gen_random_uuid(),
  created_at  timestamptz not null default now()
);

-- Aynı odada aynı isim (büyük/küçük harf farkı gözetmeksizin) iki kez olamaz.
create unique index if not exists participants_room_name_uq
  on public.participants (room_code, lower(name));

create table if not exists public.assignments (
  room_code    text not null references public.rooms(code) on delete cascade,
  giver_id     uuid not null references public.participants(id) on delete cascade,
  receiver_id  uuid not null references public.participants(id) on delete cascade,
  primary key (room_code, giver_id),
  unique (room_code, receiver_id),
  check (giver_id <> receiver_id)
);

-- ---------------------------------------------------------------------
--  Doğrudan erişimi kapat
-- ---------------------------------------------------------------------
alter table public.rooms        enable row level security;
alter table public.participants enable row level security;
alter table public.assignments  enable row level security;

revoke all on public.rooms, public.participants, public.assignments from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on public.rooms, public.participants, public.assignments from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on public.rooms, public.participants, public.assignments from authenticated';
  end if;
end $$;

-- ---------------------------------------------------------------------
--  Yardımcılar
-- ---------------------------------------------------------------------

-- İsmi temizle: baş/son boşluk sil, çoklu boşlukları teke indir.
create or replace function public._clean_name(p_name text)
returns text
language plpgsql
immutable
as $$
declare
  v text := regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g');
begin
  if length(v) < 2 then
    raise exception 'İsim en az 2 karakter olmalı.';
  end if;
  if length(v) > 30 then
    raise exception 'İsim en fazla 30 karakter olabilir.';
  end if;
  return v;
end;
$$;

create or replace function public._clean_budget(p_budget text)
returns text
language plpgsql
immutable
as $$
declare
  v text := nullif(btrim(coalesce(p_budget, '')), '');
begin
  if v is not null and length(v) > 40 then
    raise exception 'Bütçe en fazla 40 karakter olabilir.';
  end if;
  return v;
end;
$$;

-- ---------------------------------------------------------------------
--  RPC: oda oluştur  (oluşturan kişi lider + ilk katılımcı olur)
-- ---------------------------------------------------------------------
create or replace function public.create_room(p_name text, p_budget text default null, p_gift_date date default null)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name  text := _clean_name(p_name);
  v_code  text;
  v_token uuid := gen_random_uuid();
  i int := 0;
begin
  loop
    v_code := lpad((floor(random() * 1000000))::int::text, 6, '0');
    exit when not exists (select 1 from rooms where code = v_code);
    i := i + 1;
    if i > 50 then raise exception 'Oda kodu üretilemedi, tekrar deneyin.'; end if;
  end loop;

  insert into rooms (code, leader_token, budget, gift_date)
  values (v_code, v_token, _clean_budget(p_budget), p_gift_date);

  insert into participants (room_code, name, token)
  values (v_code, v_name, v_token);

  return json_build_object('code', v_code, 'token', v_token, 'name', v_name);
end;
$$;

-- ---------------------------------------------------------------------
--  RPC: oda bilgisi (token gerektirmez, isim listesi DÖNMEZ)
-- ---------------------------------------------------------------------
create or replace function public.room_info(p_code text)
returns json
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  r rooms;
begin
  select * into r from rooms where code = btrim(p_code);
  if not found then
    raise exception 'Bu kodla bir oda bulunamadı.';
  end if;
  return json_build_object(
    'code', r.code,
    'status', r.status,
    'budget', r.budget,
    'gift_date', r.gift_date,
    'count', (select count(*) from participants where room_code = r.code)
  );
end;
$$;

-- ---------------------------------------------------------------------
--  RPC: odaya katıl
-- ---------------------------------------------------------------------
create or replace function public.join_room(p_code text, p_name text)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name  text := _clean_name(p_name);
  r       rooms;
  v_token uuid;
begin
  -- Odayı kilitle: çekilişle aynı anda katılım yarışını önler.
  select * into r from rooms where code = btrim(p_code) for update;
  if not found then
    raise exception 'Bu kodla bir oda bulunamadı.';
  end if;
  if r.status <> 'open' then
    raise exception 'Bu odada çekiliş yapıldı, yeni katılım kapalı.';
  end if;
  if (select count(*) from participants where room_code = r.code) >= 100 then
    raise exception 'Oda dolu (en fazla 100 kişi).';
  end if;
  if exists (select 1 from participants where room_code = r.code and lower(name) = lower(v_name)) then
    raise exception 'Bu isim zaten alınmış. Lütfen farklı bir isim (ör. soyadının baş harfi) yazın.';
  end if;

  insert into participants (room_code, name)
  values (r.code, v_name)
  returning token into v_token;

  return json_build_object('code', r.code, 'token', v_token, 'name', v_name);
end;
$$;

-- ---------------------------------------------------------------------
--  RPC: oda durumu (sadece odadaki biri görebilir; sadece isimler)
-- ---------------------------------------------------------------------
create or replace function public.room_state(p_code text, p_token uuid)
returns json
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  r  rooms;
  me participants;
begin
  select * into r from rooms where code = btrim(p_code);
  if not found then
    raise exception 'Bu kodla bir oda bulunamadı.';
  end if;
  select * into me from participants where room_code = r.code and token = p_token;
  if not found then
    raise exception 'NOT_MEMBER';
  end if;
  return json_build_object(
    'code', r.code,
    'status', r.status,
    'budget', r.budget,
    'gift_date', r.gift_date,
    'me', me.name,
    'is_leader', (r.leader_token = p_token),
    'participants', coalesce((
      select json_agg(name order by created_at) from participants where room_code = r.code
    ), '[]'::json)
  );
end;
$$;

-- ---------------------------------------------------------------------
--  RPC: lider ayarları (bütçe / tarih)
-- ---------------------------------------------------------------------
create or replace function public.update_room(p_code text, p_token uuid, p_budget text, p_gift_date date)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  r rooms;
begin
  select * into r from rooms where code = btrim(p_code) for update;
  if not found or r.leader_token <> p_token then
    raise exception 'Bu işlemi sadece grup lideri yapabilir.';
  end if;
  update rooms
     set budget = _clean_budget(p_budget), gift_date = p_gift_date
   where code = r.code;
end;
$$;

-- ---------------------------------------------------------------------
--  RPC: lider bir katılımcıyı çıkarır (çekilişten önce)
-- ---------------------------------------------------------------------
create or replace function public.remove_participant(p_code text, p_token uuid, p_name text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  r rooms;
begin
  select * into r from rooms where code = btrim(p_code) for update;
  if not found or r.leader_token <> p_token then
    raise exception 'Bu işlemi sadece grup lideri yapabilir.';
  end if;
  if r.status <> 'open' then
    raise exception 'Çekiliş yapıldıktan sonra kimse çıkarılamaz.';
  end if;
  delete from participants
   where room_code = r.code and lower(name) = lower(btrim(p_name)) and token <> r.leader_token;
end;
$$;

-- ---------------------------------------------------------------------
--  RPC: çekilişi başlat (sadece lider)
--  Katılımcılar rastgele sıralanır; her kişi sıradakine hediye alır,
--  sonuncu ilkine. Bu tek döngü sayesinde kimse kendini çekemez ve
--  herkes tam olarak bir kişiye verir / bir kişiden alır.
-- ---------------------------------------------------------------------
create or replace function public.start_draw(p_code text, p_token uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  r   rooms;
  ids uuid[];
  n   int;
begin
  select * into r from rooms where code = btrim(p_code) for update;
  if not found or r.leader_token <> p_token then
    raise exception 'Çekilişi sadece grup lideri başlatabilir.';
  end if;
  if r.status <> 'open' then
    raise exception 'Çekiliş zaten yapıldı.';
  end if;

  select array_agg(id order by gen_random_uuid()) into ids
    from participants where room_code = r.code;
  n := coalesce(array_length(ids, 1), 0);
  if n < 3 then
    raise exception 'Çekiliş için en az 3 kişi gerekli.';
  end if;

  insert into assignments (room_code, giver_id, receiver_id)
  select r.code, ids[i], ids[(i % n) + 1]
    from generate_series(1, n) as i;

  update rooms set status = 'drawn', drawn_at = now() where code = r.code;
end;
$$;

-- ---------------------------------------------------------------------
--  RPC: kendi eşleşmem — SADECE token sahibinin alıcısının adı döner
-- ---------------------------------------------------------------------
create or replace function public.my_assignment(p_code text, p_token uuid)
returns json
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  me participants;
  v_receiver text;
begin
  select * into me from participants where room_code = btrim(p_code) and token = p_token;
  if not found then
    raise exception 'NOT_MEMBER';
  end if;
  select p.name into v_receiver
    from assignments a
    join participants p on p.id = a.receiver_id
   where a.room_code = me.room_code and a.giver_id = me.id;
  if v_receiver is null then
    raise exception 'Çekiliş henüz yapılmadı.';
  end if;
  return json_build_object('receiver', v_receiver);
end;
$$;

-- ---------------------------------------------------------------------
--  Fonksiyon yetkileri: yardımcılar kapalı, RPC'ler açık
-- ---------------------------------------------------------------------
revoke all on function public._clean_name(text)   from public;
revoke all on function public._clean_budget(text) from public;

revoke all on function public.create_room(text, text, date)             from public;
revoke all on function public.room_info(text)                           from public;
revoke all on function public.join_room(text, text)                     from public;
revoke all on function public.room_state(text, uuid)                    from public;
revoke all on function public.update_room(text, uuid, text, date)       from public;
revoke all on function public.remove_participant(text, uuid, text)      from public;
revoke all on function public.start_draw(text, uuid)                    from public;
revoke all on function public.my_assignment(text, uuid)                 from public;

do $$
declare
  role_name text;
begin
  foreach role_name in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('revoke all on function public._clean_name(text), public._clean_budget(text) from %I', role_name);
      execute format('grant execute on function
        public.create_room(text, text, date),
        public.room_info(text),
        public.join_room(text, text),
        public.room_state(text, uuid),
        public.update_room(text, uuid, text, date),
        public.remove_participant(text, uuid, text),
        public.start_draw(text, uuid),
        public.my_assignment(text, uuid)
        to %I', role_name);
    end if;
  end loop;
end $$;
