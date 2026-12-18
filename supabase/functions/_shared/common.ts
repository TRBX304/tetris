// 各 Edge Function で共通に使うもの
import { createClient, SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';

export const CORS = {
    'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info',
};

export function json(body: unknown, status = 200) {
    return Response.json(body, { status, headers: CORS });
}

export function adminClient(): SupabaseClient {
    return createClient(
        Deno.env.get('SUPABASE_URL')!,
        Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
        { auth: { persistSession: false } }
    );
}

// Authorization ヘッダーの JWT から、匿名ログインのユーザーIDを取り出す
// anon キーだけのとき・期限切れのときは null
export async function getUserId(req: Request, supabase: SupabaseClient): Promise<string | null> {
    const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
    if (!token) return null;
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data?.user) return null;
    return data.user.id;
}

// players の行がなければ作る（初回だけ）
export type Player = { id: string; name: string; dan: number | null };

export async function ensurePlayer(supabase: SupabaseClient, userId: string): Promise<Player> {
    const { data } = await supabase.from('players').select('id, name, dan').eq('id', userId).maybeSingle();
    if (data) return data as Player;
    const { error } = await supabase
        .from('players').upsert({ id: userId }, { onConflict: 'id', ignoreDuplicates: true });
    if (error) throw error;
    const { data: again, error: e2 } = await supabase.from('players').select('id, name, dan').eq('id', userId).single();
    if (e2 || !again) throw e2 ?? new Error('player_not_found');
    return again as Player;
}

export async function sha256(text: string): Promise<string> {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}
