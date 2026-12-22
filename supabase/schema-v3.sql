-- =============================================
-- TETLIKE スキーマ v3
--   名前＋パスワードのログイン／名前の早い者勝ち
--   v2（schema-v2.sql）を流したあとに、これを1回だけ実行する（2回流しても壊れない）
-- =============================================

-- ---------- players に列を足す ----------
-- registered : パスワードを登録したアカウントか（false = 端末だけの匿名）
-- name_key   : 名前の比較用。全角/半角・大文字/小文字の違いをなくしたもの（NaK と ＮＡＫ と nak は同じ名前）
alter table players add column if not exists registered boolean not null default false;
alter table players add column if not exists name_key text
    generated always as (lower(normalize(name, NFKC))) stored;

-- パスワードを登録した人どうしでは、同じ名前は絶対に作れない（ログインに使うため）
create unique index if not exists idx_players_registered_name on players(name_key) where registered;
create index if not exists idx_players_name_key on players(name_key);

-- ---------- 名前を変える（ほかの人が使っている名前はだめ） ----------
-- 戻り値: 'ok' | 'taken' | 'reserved'（登録した人は「名無し」に戻せない）
create or replace function set_player_name(p_id uuid, p_name text)
returns text
language plpgsql
set search_path = public
as $$
declare
    k text := lower(normalize(p_name, NFKC));
begin
    -- 同時に同じ名前を取り合っても、1人ずつ順番に確かめる
    perform pg_advisory_xact_lock(hashtext('tetlike_player_name'));
    if k = '名無し' then
        if exists (select 1 from players where id = p_id and registered) then
            return 'reserved';
        end if;
    elsif not exists (select 1 from players where id = p_id and name_key = k)      -- 自分の名前の大文字小文字だけ変えるのはOK
      and exists (select 1 from players where id <> p_id and name_key = k) then
        return 'taken';
    end if;
    update players set name = p_name where id = p_id;
    return 'ok';
end $$;

-- ---------- 今の名前でパスワード登録する権利を取る ----------
-- 戻り値: 'ok' | 'taken'（先に登録した人がいる）| 'need_name' | 'already'
create or replace function claim_registration(p_id uuid)
returns text
language plpgsql
set search_path = public
as $$
declare
    me players%rowtype;
begin
    perform pg_advisory_xact_lock(hashtext('tetlike_player_name'));
    select * into me from players where id = p_id for update;
    if me.registered then return 'already'; end if;
    if me.name_key = '名無し' then return 'need_name'; end if;
    if exists (select 1 from players where id <> p_id and registered and name_key = me.name_key) then
        return 'taken';
    end if;
    update players set registered = true where id = p_id;
    return 'ok';
end $$;

-- ---------- 名前からログインするアカウントを探す ----------
create or replace function find_login(p_name text)
returns uuid
language sql stable
set search_path = public
as $$
    select id from players where registered and name_key = lower(normalize(p_name, NFKC));
$$;

-- ---------- パスワードの総当たり対策（一定時間に試せる回数を決める） ----------
create table if not exists login_attempts (
    key          text primary key,          -- 名前・IP・アカウントのどれか（ハッシュ）
    count        int not null default 0,
    window_start timestamptz not null default now()
);
alter table login_attempts enable row level security;

-- 1回数えて、まだ上限以内なら true
create or replace function count_attempt(p_key text, p_limit int, p_window_sec int)
returns boolean
language plpgsql
set search_path = public
as $$
declare
    c int;
begin
    delete from login_attempts where window_start < now() - interval '1 day';
    insert into login_attempts as a (key, count, window_start) values (p_key, 1, now())
    on conflict (key) do update set
        count        = case when a.window_start < now() - make_interval(secs => p_window_sec) then 1 else a.count + 1 end,
        window_start = case when a.window_start < now() - make_interval(secs => p_window_sec) then now() else a.window_start end
    returning count into c;
    return c <= p_limit;
end $$;

-- 関数は Edge Function（service_role）からだけ呼ぶ
revoke execute on function set_player_name(uuid, text)      from public, anon, authenticated;
revoke execute on function claim_registration(uuid)         from public, anon, authenticated;
revoke execute on function find_login(text)                 from public, anon, authenticated;
revoke execute on function count_attempt(text, int, int)    from public, anon, authenticated;
grant  execute on function set_player_name(uuid, text)      to service_role;
grant  execute on function claim_registration(uuid)         to service_role;
grant  execute on function find_login(text)                 to service_role;
grant  execute on function count_attempt(text, int, int)    to service_role;
