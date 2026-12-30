import { servir } from "./garde.ts";
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

// Edge Function: planning-repas
// Valider une recette = l'ajouter au menu de la semaine ; la liste de courses est
// recalculée automatiquement à chaque changement (union des ingrédients des recettes
// validées), en conservant l'état "acheté" des ingrédients déjà cochés.
// Depuis le 21/12/2026 : on peut aussi ajouter des articles à la main (colonne `manuel`) ;
// ils ne sont jamais effacés par le recalcul, seulement par « supprimer_course ».
// Depuis le 30/12/2026 : les articles non cochés des semaines passées restent dans la liste
// (sans limite pour ceux ajoutés à la main, 4 semaines pour ceux qui viennent d'une recette).

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

function lundiDeLaSemaine(dateISO: string): string {
  const d = new Date(`${dateISO}T00:00:00Z`);
  const jour = d.getUTCDay(); // 0 = dimanche
  const diff = jour === 0 ? -6 : 1 - jour;
  d.setUTCDate(d.getUTCDate() + diff);
  return d.toISOString().slice(0, 10);
}

async function regenererListeCourses(supabase: any, semaine: string) {
  const { data: planning } = await supabase
    .from("orga_planning_repas")
    .select("recette_id")
    .eq("semaine_debut", semaine);

  const recetteIds = (planning ?? []).map((p: any) => p.recette_id);

  const ingredientsSet = new Set<string>();
  if (recetteIds.length > 0) {
    const { data: recettes } = await supabase
      .from("orga_recettes")
      .select("ingredients")
      .in("id", recetteIds);
    for (const r of recettes ?? []) {
      for (const ing of r.ingredients ?? []) ingredientsSet.add(ing);
    }
  }

  const { data: existants } = await supabase
    .from("orga_liste_courses")
    .select("ingredient, achete, manuel")
    .eq("semaine_debut", semaine);

  const existantsMap = new Map((existants ?? []).map((e: any) => [e.ingredient, e]));

  // Les articles ajoutés à la main restent, même s'ils ne viennent d'aucune recette.
  const aSupprimer = (existants ?? []).filter((e: any) => !e.manuel && !ingredientsSet.has(e.ingredient)).map((e: any) => e.ingredient);
  if (aSupprimer.length > 0) {
    await supabase.from("orga_liste_courses").delete().eq("semaine_debut", semaine).in("ingredient", aSupprimer);
  }

  const lignes = [...ingredientsSet].map((ing) => ({
    semaine_debut: semaine,
    ingredient: ing,
    achete: (existantsMap.get(ing) as any)?.achete ?? false,
    manuel: (existantsMap.get(ing) as any)?.manuel ?? false,
  }));
  if (lignes.length > 0) {
    await supabase.from("orga_liste_courses").upsert(lignes, { onConflict: "semaine_debut,ingredient" });
  }
}

// Articles des semaines passées encore à acheter, du plus récent au plus ancien.
async function coursesEnAttente(supabase: any, semaine: string) {
  const limite = new Date(`${semaine}T00:00:00Z`);
  limite.setUTCDate(limite.getUTCDate() - 28);
  const { data, error } = await supabase
    .from("orga_liste_courses")
    .select("id, ingredient, achete, manuel, created_at, semaine_debut")
    .lt("semaine_debut", semaine)
    .eq("achete", false)
    .order("semaine_debut", { ascending: false })
    .order("created_at", { ascending: true });
  if (error) throw error;
  const depuis = limite.toISOString().slice(0, 10);
  return (data ?? []).filter((c: any) => c.manuel || c.semaine_debut >= depuis);
}

const memeArticle = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

async function etatComplet(supabase: any, semaine: string) {
  const { data: planningRows } = await supabase
    .from("orga_planning_repas")
    .select("recette_id")
    .eq("semaine_debut", semaine);
  const idsValides = (planningRows ?? []).map((p: any) => p.recette_id);

  const { data: toutesRecettes } = await supabase
    .from("orga_recettes")
    .select("id, nom, description, categorie, ingredients, temps_assemblage_minutes, sans_gluten, composants_prep_avance, exception")
    .eq("exception", false)
    .order("nom", { ascending: true });

  const recettesPlanning = (toutesRecettes ?? []).filter((r: any) => idsValides.includes(r.id));

  const { data: listeCourses } = await supabase
    .from("orga_liste_courses")
    .select("ingredient, achete, manuel, created_at")
    .eq("semaine_debut", semaine)
    .order("achete", { ascending: true })
    .order("manuel", { ascending: false })
    .order("created_at", { ascending: true });

  // On complète avec ce qui restait à acheter, sans doublon, avant les articles déjà cochés.
  const actuelle = listeCourses ?? [];
  const vus = new Set(actuelle.map((c: any) => c.ingredient.toLowerCase()));
  const reportes = [];
  for (const c of await coursesEnAttente(supabase, semaine)) {
    const cle = c.ingredient.toLowerCase();
    if (vus.has(cle)) continue;
    vus.add(cle);
    reportes.push({ ingredient: c.ingredient, achete: false, manuel: c.manuel, created_at: c.created_at });
  }
  const liste = [...actuelle.filter((c: any) => !c.achete), ...reportes, ...actuelle.filter((c: any) => c.achete)];

  return {
    semaine_debut: semaine,
    recettes_planning: recettesPlanning,
    recettes_disponibles: toutesRecettes ?? [],
    liste_courses: liste,
  };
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

    if (req.method === "GET") {
      const url = new URL(req.url);
      const dateParam = url.searchParams.get("date") ?? new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Paris" });
      const semaine = lundiDeLaSemaine(dateParam);
      return new Response(JSON.stringify(await etatComplet(supabase, semaine)), {
        headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
      });
    }

    if (req.method === "POST") {
      const body = await req.json();
      const semaine = lundiDeLaSemaine(body.semaine_debut ?? new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Paris" }));

      if (body.type === "valider") {
        if (!body.recette_id) throw new Error("recette_id manquant");
        await supabase.from("orga_planning_repas").upsert(
          { semaine_debut: semaine, recette_id: body.recette_id },
          { onConflict: "semaine_debut,recette_id" },
        );
        await regenererListeCourses(supabase, semaine);
      } else if (body.type === "retirer") {
        if (!body.recette_id) throw new Error("recette_id manquant");
        await supabase.from("orga_planning_repas").delete().eq("semaine_debut", semaine).eq("recette_id", body.recette_id);
        await regenererListeCourses(supabase, semaine);
      } else if (body.type === "vider_semaine") {
        await supabase.from("orga_planning_repas").delete().eq("semaine_debut", semaine);
        await regenererListeCourses(supabase, semaine);
      } else if (body.type === "cocher_course") {
        if (!body.ingredient) throw new Error("ingredient manquant");
        const achete = !!body.achete;
        const { data: modifies, error } = await supabase
          .from("orga_liste_courses")
          .update({ achete })
          .eq("semaine_debut", semaine)
          .eq("ingredient", body.ingredient)
          .select("id");
        if (error) throw error;
        if (achete) {
          const anciens = (await coursesEnAttente(supabase, semaine)).filter((c: any) => memeArticle(c.ingredient, body.ingredient));
          // Un article reporté rejoint la semaine en cours : il reste visible, coché, et peut être décoché.
          if (!modifies?.length && anciens.length) {
            const premier = anciens.shift();
            const { error: e } = await supabase.from("orga_liste_courses").update({ semaine_debut: semaine, achete: true }).eq("id", premier.id);
            if (e) throw e;
          }
          if (anciens.length) {
            const { error: e } = await supabase.from("orga_liste_courses").update({ achete: true }).in("id", anciens.map((c: any) => c.id));
            if (e) throw e;
          }
        }
      } else if (body.type === "ajouter_courses") {
        // Un ou plusieurs articles (tableau ou texte avec un article par ligne).
        const brut: string[] = Array.isArray(body.ingredients) ? body.ingredients : String(body.ingredients ?? "").split("\n");
        const vus = new Set<string>();
        const propres = brut
          .map((t) => String(t).replace(/^[\s\-•*·–]+/, "").trim().slice(0, 120))
          .filter((t) => t && !vus.has(t.toLowerCase()) && vus.add(t.toLowerCase()));
        if (!propres.length) throw new Error("aucun article à ajouter");
        const { data: existants } = await supabase.from("orga_liste_courses").select("ingredient").eq("semaine_debut", semaine);
        const enAttente = await coursesEnAttente(supabase, semaine);
        const deja = new Set([...(existants ?? []), ...enAttente].map((e: any) => e.ingredient.toLowerCase()));
        const lignes = propres.filter((t) => !deja.has(t.toLowerCase())).map((t) => ({ semaine_debut: semaine, ingredient: t, achete: false, manuel: true }));
        if (lignes.length) {
          const { error } = await supabase.from("orga_liste_courses").insert(lignes);
          if (error) throw error;
        }
      } else if (body.type === "supprimer_course") {
        if (!body.ingredient) throw new Error("ingredient manquant");
        await supabase.from("orga_liste_courses").delete().eq("semaine_debut", semaine).eq("ingredient", body.ingredient).eq("manuel", true);
        const anciens = (await coursesEnAttente(supabase, semaine)).filter((c: any) => c.manuel && memeArticle(c.ingredient, body.ingredient));
        if (anciens.length) await supabase.from("orga_liste_courses").delete().in("id", anciens.map((c: any) => c.id));
      } else {
        throw new Error(`Type d'action inconnu: ${body.type}`);
      }

      return new Response(JSON.stringify(await etatComplet(supabase, semaine)), {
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
