import { servir } from "./garde.ts";
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import solarlunarPkg from "npm:solarlunar@1";

const solarlunar: any = (solarlunarPkg as any).default ?? solarlunarPkg;

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
};

// Élément chinois du moment (même règle que get-calendrier-unifie : terme solaire actif,
// et « Terre » pendant les 18 jours qui précèdent chaque début de saison).
// Ajouté le 20/12/2026 : la Vue du jour affichait « Semaine du Feu » en dur, toute l'année.
const TERM_ELEMENT: Record<string, string> = {
  "立春": "bois", "雨水": "bois", "惊蛰": "bois", "春分": "bois", "清明": "bois", "谷雨": "bois",
  "立夏": "feu", "小满": "feu", "芒种": "feu", "夏至": "feu", "小暑": "feu", "大暑": "feu",
  "立秋": "metal", "处暑": "metal", "白露": "metal", "秋分": "metal", "寒露": "metal", "霜降": "metal",
  "立冬": "eau", "小雪": "eau", "大雪": "eau", "冬至": "eau", "小寒": "eau", "大寒": "eau",
};
const START_OF_SEASON = new Set(["立春", "立夏", "立秋", "立冬"]);
const ELEMENT_LABEL: Record<string, string> = { bois: "Bois", feu: "Feu", terre: "Terre", metal: "Métal", eau: "Eau" };

function addDays(d: Date, n: number): Date { const r = new Date(d); r.setUTCDate(r.getUTCDate() + n); return r; }
function parseISO(s: string): Date { const [y, m, d] = s.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)); }

function elementActifPourDate(dateISO: string): string | null {
  const date = parseISO(dateISO);
  let currentTerm: string | null = null;
  for (let offset = 40; offset >= 0; offset--) {
    const d = addDays(date, -offset);
    const r = solarlunar.solar2lunar(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
    if (r.isTerm) currentTerm = r.term;
  }
  if (!currentTerm) return null;
  for (let offset = 1; offset <= 18; offset++) {
    const d = addDays(date, offset);
    const r = solarlunar.solar2lunar(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
    if (r.isTerm && START_OF_SEASON.has(r.term)) return "terre";
  }
  return TERM_ELEMENT[currentTerm] ?? null;
}

// Calcule le décalage UTC réel de Paris (+01:00 en hiver / +02:00 en été).
function offsetParis(dateISO: string): string {
  const probe = new Date(`${dateISO}T12:00:00Z`);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Europe/Paris",
    timeZoneName: "shortOffset",
  }).formatToParts(probe);
  const tzPart = parts.find((p) => p.type === "timeZoneName")?.value ?? "GMT+1";
  const match = tzPart.match(/GMT([+-]\d+)/);
  const hours = match ? parseInt(match[1], 10) : 1;
  const sign = hours >= 0 ? "+" : "-";
  return `${sign}${String(Math.abs(hours)).padStart(2, "0")}:00`;
}

servir(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }

  try {
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const url = new URL(req.url);
    const dateParam = url.searchParams.get("date");
    const today = dateParam ?? new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Paris" });

    const { data: rituel, error: errRituel } = await supabase
      .rpc("orga_get_rituel_du_jour", { p_date: today })
      .maybeSingle();
    if (errRituel) throw errRituel;

    const { data: creneauxLibres, error: errLibres } = await supabase
      .rpc("orga_get_creneaux_libres", {
        p_date_debut: today,
        p_date_fin: today,
      });
    if (errLibres) throw errLibres;

    const offset = offsetParis(today);
    const startOfDay = `${today}T00:00:00${offset}`;
    const endOfDay = `${today}T23:59:59${offset}`;
    const { data: creneauxOccupes, error: errOccupes } = await supabase
      .from("orga_creneaux_agenda")
      .select("source, titre, date_debut, date_fin, toute_la_journee")
      .gte("date_debut", startOfDay)
      .lte("date_debut", endOfDay)
      .order("toute_la_journee", { ascending: false })
      .order("date_debut", { ascending: true });
    if (errOccupes) throw errOccupes;

    const { data: phaseCycle, error: errPhase } = await supabase
      .rpc("orga_get_phase_cycle", { p_date: today })
      .maybeSingle();
    if (errPhase) throw errPhase;

    const { data: checkinEnergie } = await supabase
      .from("orga_checkins_energie")
      .select("valeur_energie, moment, created_at")
      .gte("created_at", startOfDay)
      .lte("created_at", endOfDay)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    let element: string | null = null;
    try { element = elementActifPourDate(today); } catch (_e) { element = null; }

    return new Response(
      JSON.stringify({
        date: today,
        rituel: rituel ?? null,
        creneaux_libres: creneauxLibres ?? [],
        creneaux_occupes: creneauxOccupes ?? [],
        phase_cycle: phaseCycle ?? null,
        checkin_energie: checkinEnergie ?? null,
        element,
        element_label: element ? ELEMENT_LABEL[element] : null,
      }),
      { headers: { ...CORS_HEADERS, "Content-Type": "application/json" } },
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: String(err) }),
      { status: 500, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } },
    );
  }
});
