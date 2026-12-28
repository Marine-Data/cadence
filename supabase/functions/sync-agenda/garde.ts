import { createClient } from "jsr:@supabase/supabase-js@2";

// Garde commune à tous les services de Cadence.
// Passe seulement : la propriétaire connectée, ou une tâche automatique munie de la clé interne.
// La clé publique du site ne suffit plus. En cas de doute ou d'erreur : refus.
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

async function autorise(req: Request): Promise<boolean> {
  try {
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const cle = req.headers.get("x-cadence-cle");
    if (cle) {
      const { data, error } = await admin.rpc("cadence_acces", { p_uid: null, p_cle: cle });
      return !error && data === true;
    }
    const jeton = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    if (!jeton) return false;
    const { data: u, error: e } = await admin.auth.getUser(jeton);
    if (e || !u?.user) return false;
    const { data, error } = await admin.rpc("cadence_acces", { p_uid: u.user.id, p_cle: null });
    return !error && data === true;
  } catch (_e) {
    return false;
  }
}

export function servir(traiter: (req: Request) => Response | Promise<Response>) {
  Deno.serve(async (req: Request) => {
    if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
    if (!(await autorise(req))) {
      return new Response(JSON.stringify({ error: "Connexion requise" }), {
        status: 401,
        headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
      });
    }
    return await traiter(req);
  });
}

// À transmettre quand un service en appelle un autre.
export function entetesInternes(req: Request): Record<string, string> {
  const cle = req.headers.get("x-cadence-cle");
  return cle ? { "x-cadence-cle": cle } : {};
}
