import { servir } from "./garde.ts";
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

// Décalage réel de Paris (+01:00 en hiver, +02:00 en été). Avant, "+02:00" était codé en dur :
// en hiver, une énergie saisie entre 23h et minuit n'apparaissait pas comme « aujourd'hui ».
function offsetParis(dateISO: string): string {
  const probe = new Date(`${dateISO}T12:00:00Z`);
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Paris", timeZoneName: "shortOffset" }).formatToParts(probe);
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

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Paris" });

  async function etatActuel() {
    const offset = offsetParis(today);
    const startOfDay = `${today}T00:00:00${offset}`;
    const endOfDay = `${today}T23:59:59${offset}`;

    const { data: energieAujourdhui } = await supabase
      .from("orga_checkins_energie")
      .select("valeur_energie, moment, fatigue_additionnelle, created_at")
      .gte("created_at", startOfDay)
      .lte("created_at", endOfDay)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    const { data: sommeilAujourdhui } = await supabase
      .from("orga_checkins_sommeil")
      .select("jugement, jour")
      .eq("jour", today)
      .maybeSingle();

    const { data: dernierCycle } = await supabase
      .from("orga_cycle_evenements")
      .select("date_debut, longueur_cycle_estimee, duree_regles_estimee")
      .order("date_debut", { ascending: false })
      .limit(1)
      .maybeSingle();

    const { data: phaseCycle } = await supabase
      .rpc("orga_get_phase_cycle", { p_date: today })
      .maybeSingle();

    const { data: palierDuJour } = await supabase
      .rpc("orga_get_palier_du_jour", { p_date: today })
      .maybeSingle();

    const { data: sportAujourdhui } = await supabase
      .from("orga_activites_sport")
      .select("titre, type_activite, duree_minutes, distance_km, denivele_m_positif, calories, allure, source")
      .eq("date_activite", today)
      .order("created_at", { ascending: false });

    return {
      date: today,
      energie_aujourdhui: energieAujourdhui ?? null,
      sommeil_aujourdhui: sommeilAujourdhui ?? null,
      dernier_cycle: dernierCycle ?? null,
      phase_cycle: phaseCycle ?? null,
      palier_du_jour: palierDuJour ?? null,
      sport_aujourdhui: sportAujourdhui ?? [],
    };
  }

  try {
    if (req.method === "GET") {
      return new Response(JSON.stringify(await etatActuel()), {
        headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
      });
    }

    if (req.method === "POST") {
      const body = await req.json();
      const { type } = body;

      if (type === "energie") {
        const valeur = Number(body.valeur_energie);
        if (!Number.isFinite(valeur) || valeur < 0 || valeur > 100) {
          throw new Error("valeur_energie invalide (0-100 attendu)");
        }
        const moment = ["matin", "soir", "ponctuel"].includes(body.moment) ? body.moment : "ponctuel";
        const fatigueAdditionnelle = body.fatigue_additionnelle === true;
        const { error } = await supabase
          .from("orga_checkins_energie")
          .insert({ valeur_energie: valeur, moment, fatigue_additionnelle: fatigueAdditionnelle });
        if (error) throw error;
      } else if (type === "sommeil") {
        const jugement = body.jugement;
        if (!["complet", "court", "perturbe"].includes(jugement)) {
          throw new Error("jugement invalide (complet, court ou perturbe attendu)");
        }
        const jour = body.jour ?? today;
        const { error } = await supabase
          .from("orga_checkins_sommeil")
          .upsert({ jour, jugement }, { onConflict: "jour" });
        if (error) throw error;
      } else if (type === "cycle") {
        const dateDebut = body.date_debut;
        if (!dateDebut || !/^\d{4}-\d{2}-\d{2}$/.test(dateDebut)) {
          throw new Error("date_debut invalide (YYYY-MM-DD attendu)");
        }
        if (dateDebut > today) throw new Error("La date de début ne peut pas être dans le futur");
        const longueur = Number(body.longueur_cycle_estimee ?? 28);
        const dureeRegles = Number(body.duree_regles_estimee ?? 5);
        const { error } = await supabase
          .from("orga_cycle_evenements")
          .upsert(
            {
              date_debut: dateDebut,
              longueur_cycle_estimee: longueur,
              duree_regles_estimee: dureeRegles,
            },
            { onConflict: "date_debut" },
          );
        if (error) throw error;
      } else if (type === "sport") {
        const typeActivite = body.type_activite;
        const dureeMinutes = Number(body.duree_minutes);
        if (!typeActivite || !Number.isFinite(dureeMinutes) || dureeMinutes <= 0) {
          throw new Error("type_activite et duree_minutes (>0) requis");
        }
        const source = body.source === "photo_ia" ? "photo_ia" : "manuel";

        const row: Record<string, unknown> = {
          type_activite: typeActivite,
          duree_minutes: dureeMinutes,
          date_activite: body.date_activite ?? today,
          source,
        };
        if (body.titre) row.titre = String(body.titre).slice(0, 200);
        if (body.distance_km != null && Number.isFinite(Number(body.distance_km))) {
          row.distance_km = Number(body.distance_km);
        }
        if (body.denivele_m_positif != null && Number.isFinite(Number(body.denivele_m_positif))) {
          row.denivele_m_positif = Number(body.denivele_m_positif);
        }
        if (body.calories != null && Number.isFinite(Number(body.calories))) {
          row.calories = Number(body.calories);
        }
        if (body.allure) row.allure = String(body.allure).slice(0, 50);
        if (body.donnees_brutes != null) row.donnees_brutes = body.donnees_brutes;

        const { error } = await supabase.from("orga_activites_sport").insert(row);
        if (error) throw error;
      } else {
        throw new Error(`type de check-in inconnu : ${type}`);
      }

      return new Response(JSON.stringify({ ok: true, ...(await etatActuel()) }), {
        headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
      });
    }

    return new Response(JSON.stringify({ error: "Méthode non supportée" }), {
      status: 405,
      headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err) }), {
      status: 400,
      headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
    });
  }
});
