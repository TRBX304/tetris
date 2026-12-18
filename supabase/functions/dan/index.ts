import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { CORS, json, adminClient, getUserId, ensurePlayer } from '../_shared/common.ts';

// =============================================
// 段位認定
//   Easy → Normal → Hard → Expert → Master → Inferno を、それぞれ2本先取で勝ち抜く
//   段位 = 勝ち抜いた難易度の数（0=ビギナー … 5=超人, 6=人間卒業）
//
//   { action: 'start' }                       … 挑戦を始める（認定IDを発行）
//   { action: 'match_start',  id }            … 1試合の開始（サーバー時刻を記録）
//   { action: 'match_result', id, result }    … 1試合の結果 'win' | 'lose' | 'draw'
//
// 勝ち負けは端末からの申告だが、順番（2本先取）と試合時間はサーバーが見張る。
// 段位はサーバーが記録した勝敗から決まる。過去最高の段位を残す。
// =============================================

const STAGE_COUNT = 6;
const WINS_TO_ADVANCE = 2;
const MIN_WIN_MS = 20_000;                 // これより短い時間での勝ちは受け付けない
const CHALLENGE_TTL_MS = 3 * 60 * 60_000;  // 3時間たった挑戦は無効
const STAGE_NAMES = ['easy', 'normal', 'hard', 'expert', 'master', 'inferno'];

type Challenge = {
    id: string; player_id: string; stage: number; wins: number; losses: number;
    match_started_at: string | null; status: string; result: number | null;
    log: unknown[]; created_at: string;
};

function view(ch: Challenge, best: number | null, improved = false) {
    return {
        id: ch.id, stage: ch.stage, wins: ch.wins, losses: ch.losses,
        status: ch.status, result: ch.result, best, improved,
        difficulty: STAGE_NAMES[ch.stage] ?? null,
    };
}

serve(async (req) => {
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });

    try {
        const supabase = adminClient();
        const userId = await getUserId(req, supabase);
        if (!userId) return json({ error: 'unauthorized' }, 401);
        const player = await ensurePlayer(supabase, userId);
        const body = await req.json().catch(() => ({}));

        // ---------- 挑戦を始める ----------
        if (body.action === 'start') {
            // 前の挑戦が残っていたら終わらせる（段位はもう記録済み）
            await supabase.from('dan_challenges')
                .update({ status: 'abandoned', finished_at: new Date().toISOString() })
                .eq('player_id', userId).eq('status', 'active');

            const { data: ch, error } = await supabase.from('dan_challenges')
                .insert({ player_id: userId }).select('*').single();
            if (error) throw error;

            // 受けた時点で少なくとも「ビギナー」
            let best = player.dan;
            if (best === null || best === undefined) {
                best = 0;
                await supabase.from('players').update({ dan: 0, dan_at: new Date().toISOString() }).eq('id', userId);
            }
            return json(view(ch as Challenge, best));
        }

        // ---------- ここから先は挑戦中の操作 ----------
        if (typeof body.id !== 'string') return json({ error: 'invalid_params' }, 400);
        const { data: found } = await supabase.from('dan_challenges')
            .select('*').eq('id', body.id).eq('player_id', userId).maybeSingle();
        const ch = found as Challenge | null;
        if (!ch || ch.status !== 'active') return json({ error: 'invalid_challenge' }, 400);
        if (Date.now() - Date.parse(ch.created_at) > CHALLENGE_TTL_MS) {
            await supabase.from('dan_challenges').update({ status: 'abandoned', finished_at: new Date().toISOString() }).eq('id', ch.id);
            return json({ error: 'expired' }, 400);
        }

        if (body.action === 'match_start') {
            const startedAt = new Date().toISOString();
            const { error } = await supabase.from('dan_challenges').update({ match_started_at: startedAt }).eq('id', ch.id);
            if (error) throw error;
            return json(view({ ...ch, match_started_at: startedAt }, player.dan));
        }

        if (body.action === 'match_result') {
            const result = body.result;
            if (!['win', 'lose', 'draw'].includes(result)) return json({ error: 'invalid_params' }, 400);
            if (!ch.match_started_at) return json({ error: 'no_match' }, 400);

            const elapsed = Date.now() - Date.parse(ch.match_started_at);
            if (result === 'win' && elapsed < MIN_WIN_MS) {
                console.warn(`[DAN REJECT] too_fast | player=${userId} | stage=${ch.stage} | ms=${elapsed}`);
                await supabase.from('dan_challenges').update({ match_started_at: null }).eq('id', ch.id);
                return json({ error: 'too_fast' }, 400);
            }

            let { stage, wins, losses } = ch;
            let status = 'active';
            let finalResult: number | null = null;
            if (result === 'win') wins++;
            if (result === 'lose') losses++;
            // draw はその試合をなかったことにする

            let advanced = false;
            if (wins >= WINS_TO_ADVANCE) {
                stage++; wins = 0; losses = 0; advanced = true;
                if (stage >= STAGE_COUNT) { status = 'finished'; finalResult = STAGE_COUNT; }
            } else if (losses >= WINS_TO_ADVANCE) {
                status = 'finished'; finalResult = stage;
            }

            const log = [...(ch.log ?? []), { stage: ch.stage, result, ms: elapsed }];
            // 同じ結果の二重送信を防ぐため、試合開始時刻が変わっていないときだけ更新する
            const { data: updated, error } = await supabase.from('dan_challenges')
                .update({
                    stage, wins, losses, status, result: finalResult, log,
                    match_started_at: null,
                    finished_at: status === 'finished' ? new Date().toISOString() : null,
                })
                .eq('id', ch.id).eq('match_started_at', ch.match_started_at)
                .select('*');
            if (error) throw error;
            if (!updated || updated.length === 0) return json({ error: 'conflict' }, 409);

            // 難易度を勝ち抜いたら、その時点で最高段位を更新（途中でやめても残る）
            let best: number | null = player.dan;
            let improved = false;
            if (advanced && (best === null || stage > best)) {
                best = stage;
                improved = true;
                await supabase.from('players').update({ dan: stage, dan_at: new Date().toISOString() }).eq('id', userId);
            }
            return json(view(updated[0] as Challenge, best, improved));
        }

        return json({ error: 'invalid_action' }, 400);
    } catch (e) {
        return json({ error: String(e) }, 500);
    }
});
