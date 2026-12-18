-- =============================================
-- TETRIS-LIKE スキーマ v2
--   端末ごとの匿名ID（Supabase 匿名ログイン）／1人1行のランキング／段位認定
--   v1（schema.sql）を流したあとに、これを1回だけ実行する
-- =============================================

-- ---------- プレイヤー（匿名ログインのユーザー1人＝1行） ----------
create table if not exists players (
    id         uuid primary key references auth.users(id) on delete cascade,
    name       text not null default '名無し',
    dan        smallint,                 -- null = 未認定, 0..6（勝ち抜いた難易度の数）
    dan_at     timestamptz,              -- 最高段位を取った日時
    created_at timestamptz not null default now(),
    constraint players_dan_range check (dan is null or dan between 0 and 6),
    constraint players_name_len  check (char_length(name) between 1 and 16)
);
alter table players enable row level security;   -- ポリシーなし＝Edge Function（service_role）からのみ

-- ---------- 既存テーブルにプレイヤーを結びつける ----------
alter table sessions add column if not exists player_id uuid references players(id) on delete set null;
alter table scores   add column if not exists player_id uuid references players(id) on delete set null;
create index if not exists idx_scores_mode_player on scores(mode, player_id, created_at);

-- 旧ランキング（player_id のない行）は消さずに残す。新しいランキングには出ない。
-- scores は直接読ませない（player_id が見えてしまうので）。読むのは get-ranking 経由だけ
drop policy if exists "scores_select" on scores;

-- ---------- 段位認定 ----------
create table if not exists dan_challenges (
    id               uuid primary key default gen_random_uuid(),
    player_id        uuid not null references players(id) on delete cascade,
    stage            smallint not null default 0,      -- いま戦っている難易度（0=Easy … 5=Inferno, 6=全勝）
    wins             smallint not null default 0,      -- いまの難易度での勝ち数
    losses           smallint not null default 0,
    match_started_at timestamptz,                      -- 試合開始（サーバー時刻）。結果を受け取ったら null に戻す
    status           text not null default 'active',   -- active / finished / abandoned
    result           smallint,                         -- 終わったときの段位
    log              jsonb not null default '[]'::jsonb,
    created_at       timestamptz not null default now(),
    finished_at      timestamptz
);
alter table dan_challenges enable row level security;
create index if not exists idx_dan_player on dan_challenges(player_id, status);

-- ---------- ランキング（期間内の自己ベストで1人1行） ----------
-- p_period: 'all' | 'week'（月曜0時 JST から）| 'month'（1日0時 JST から）
create or replace function get_ranking(p_mode text, p_period text, p_limit int)
returns table (
    name text, dan smallint, pid text,
    score bigint, lines int, time_ms bigint, region text, created_at timestamptz
)
language sql stable
set search_path = public
as $$
    with since as (
        select case p_period
            when 'week'  then date_trunc('week',  now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo'
            when 'month' then date_trunc('month', now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo'
            else '-infinity'::timestamptz
        end as t
    ),
    best as (
        select distinct on (s.player_id)
               s.player_id, s.score, s.lines, s.time_ms, s.region, s.created_at,
               case when p_mode = 'normal'   then -s.score
                    when p_mode = 'sprint1m' then -s.lines::bigint
                    else s.time_ms end as k
        from scores s, since
        where s.mode = p_mode
          and s.player_id is not null
          and s.is_flagged = false
          and s.created_at >= since.t
        order by s.player_id, k, s.created_at
    )
    select p.name, p.dan,
           left(encode(sha256(convert_to(b.player_id::text, 'UTF8')), 'hex'), 12) as pid,
           b.score, b.lines, b.time_ms, b.region, b.created_at
    from best b
    join players p on p.id = b.player_id
    order by b.k, b.created_at
    limit greatest(1, least(p_limit, 100));
$$;

-- ---------- 段位ごとの人数（未認定は数えない） ----------
create or replace function dan_distribution()
returns table (dan smallint, count bigint)
language sql stable
set search_path = public
as $$
    select dan, count(*) from players where dan is not null group by dan order by dan;
$$;

-- 関数は Edge Function（service_role）からだけ呼ぶ
revoke execute on function get_ranking(text, text, int) from public, anon, authenticated;
revoke execute on function dan_distribution() from public, anon, authenticated;
