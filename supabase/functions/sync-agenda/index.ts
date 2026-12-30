import { servir } from "./garde.ts";
// Edge Function: sync-agenda
// Importe les agendas Outlook et Gmail (ICS) dans orga_creneaux_agenda, de minuit (heure de Paris)
// jusqu'à +30 jours.
// Corrections du 20/12/2026 :
//  - la fenêtre commençait à « maintenant » : une synchro le soir effaçait les rendez-vous
//    déjà passés de la journée (agenda du jour vide, rituel calculé sur une journée « libre ») ;
//  - une occurrence déplacée d'un événement récurrent (RECURRENCE-ID) apparaissait deux fois :
//    à son ancienne heure (par la règle de récurrence) et à la nouvelle.

import ICAL from "https://esm.sh/ical.js@1.5.0";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const WINDOW_DAYS = 30;
const MAX_OCCURRENCES_RETENUES = 60;
const MAX_ITERATIONS_BRUTES = 20000;
const BUDGET_MS = 15000;
const BUDGET_MS_PAR_EVENEMENT = 3000;

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

interface Creneau {
  source: "outlook" | "gmail";
  uid_evenement: string | null;
  titre: string | null;
  date_debut: string;
  date_fin: string;
  toute_la_journee: boolean;
  derniere_synchro?: string;
}

function offsetParis(dateISO: string): string {
  const probe = new Date(`${dateISO}T12:00:00Z`);
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Paris", timeZoneName: "shortOffset" }).formatToParts(probe);
  const tzPart = parts.find((p) => p.type === "timeZoneName")?.value ?? "GMT+1";
  const match = tzPart.match(/GMT([+-]\d+)/);
  const hours = match ? parseInt(match[1], 10) : 1;
  const sign = hours >= 0 ? "+" : "-";
  return `${sign}${String(Math.abs(hours)).padStart(2, "0")}:00`;
}

// Minuit aujourd'hui, heure de Paris.
function debutDeJourneeParis(): Date {
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Paris" });
  return new Date(`${today}T00:00:00${offsetParis(today)}`);
}

function registerTimezones(comp: any, diag: any[]) {
  const vtimezones = comp.getAllSubcomponents("vtimezone");
  diag.push({ etape: "vtimezones_trouves", nombre: vtimezones.length });
  for (const vt of vtimezones) {
    try {
      const tzid = vt.getFirstPropertyValue("tzid");
      if (!tzid) continue;
      if (ICAL.TimezoneService.has(tzid)) continue;
      const tz = new ICAL.Timezone({ component: vt, tzid });
      ICAL.TimezoneService.register(tzid, tz);
    } catch (err) {
      diag.push({ etape: "vtimezone_echec", erreur: err instanceof Error ? err.message : String(err) });
      continue;
    }
  }
}

function dedupeSlots(slots: Creneau[]): { deduped: Creneau[]; doublons: number } {
  const vus = new Map<string, Creneau>();
  for (const s of slots) {
    const cle = `${s.source}|${s.uid_evenement ?? ""}|${s.date_debut}`;
    vus.set(cle, s);
  }
  return { deduped: [...vus.values()], doublons: slots.length - vus.size };
}

function extractBusySlots(icsText: string, source: "outlook" | "gmail", deadline: number, diag: any[]): { slots: Creneau[]; tronque: boolean; nbVevents: number } {
  const rangeStart = debutDeJourneeParis();
  const rangeEnd = new Date(rangeStart.getTime() + WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const rangeStartICAL = ICAL.Time.fromJSDate(rangeStart, true);
  const rangeEndICAL = ICAL.Time.fromJSDate(rangeEnd, true);

  const jcalData = ICAL.parse(icsText);
  const comp = new ICAL.Component(jcalData);

  registerTimezones(comp, diag);

  const vevents = comp.getAllSubcomponents("vevent");
  diag.push({ etape: "vevents_trouves", nombre: vevents.length });

  // Occurrences remplacées par une version modifiée (RECURRENCE-ID) : à ne pas générer
  // depuis la règle de récurrence, la version modifiée est importée à part.
  const remplacees = new Set<string>();
  for (const v of vevents) {
    const rid = v.getFirstPropertyValue("recurrence-id");
    const uid = v.getFirstPropertyValue("uid");
    if (rid && uid) {
      try { remplacees.add(`${uid}|${rid.toJSDate().getTime()}`); } catch (_e) { /* ignore */ }
    }
  }

  const results: Creneau[] = [];
  let tronque = false;
  let traites = 0;

  for (const vevent of vevents) {
    if (Date.now() > deadline) { tronque = true; break; }
    traites++;

    const event = new ICAL.Event(vevent);
    const titre = event.summary || null;

    if (vevent.getFirstPropertyValue("status") === "CANCELLED") continue;

    const estTouteLaJournee = !!event.startDate?.isDate;

    try {
      if (event.isRecurring() && !vevent.getFirstPropertyValue("recurrence-id")) {
        const iterator = event.iterator();
        let next: any;
        let iterationsBrutes = 0;
        let occurrencesRetenues = 0;
        const deadlineEvenement = Date.now() + BUDGET_MS_PAR_EVENEMENT;

        while (
          (next = iterator.next()) &&
          iterationsBrutes < MAX_ITERATIONS_BRUTES &&
          occurrencesRetenues < MAX_OCCURRENCES_RETENUES
        ) {
          iterationsBrutes++;
          if (iterationsBrutes % 500 === 0 && Date.now() > deadlineEvenement) break;
          if (next.compare(rangeEndICAL) > 0) break;
          const startDate = next.toJSDate();
          const endDate = new Date(startDate.getTime() + event.duration.toSeconds() * 1000);
          if (endDate <= rangeStart) continue;
          if (remplacees.has(`${event.uid}|${startDate.getTime()}`)) continue;

          occurrencesRetenues++;
          results.push({
            source, uid_evenement: event.uid ?? null, titre,
            date_debut: startDate.toISOString(), date_fin: endDate.toISOString(),
            toute_la_journee: estTouteLaJournee,
          });
        }
      } else {
        const startDate = event.startDate.toJSDate();
        const endDate = event.endDate.toJSDate();
        if (endDate <= rangeStart || startDate > rangeEnd) continue;
        results.push({
          source, uid_evenement: event.uid ?? null, titre,
          date_debut: startDate.toISOString(), date_fin: endDate.toISOString(),
          toute_la_journee: estTouteLaJournee,
        });
      }
    } catch (err) {
      diag.push({ etape: "exception_evenement", titre, erreur: err instanceof Error ? err.message : String(err) });
      continue;
    }
  }

  diag.push({ etape: "fin_traitement", source, resultats: results.length, traites, total: vevents.length, tronque, occurrences_remplacees: remplacees.size });
  return { slots: results, tronque, nbVevents: vevents.length };
}

async function fetchIcs(url: string): Promise<string> {
  const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (compatible; orga-agenda-sync/1.0)" } });
  if (!res.ok) throw new Error(`Échec du téléchargement (${res.status})`);
  return await res.text();
}

servir(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });

  const debutRequete = Date.now();
  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  // ?etat=1 : heure de la dernière synchro réussie de chaque agenda, sans rien relancer (page Réglages).
  if (new URL(req.url).searchParams.get("etat")) {
    const etat: Record<string, string | null> = {};
    for (const source of ["outlook", "gmail"]) {
      const { data, error } = await supabase.from("orga_creneaux_agenda").select("derniere_synchro")
        .eq("source", source).order("derniere_synchro", { ascending: false }).limit(1);
      if (error) {
        return new Response(JSON.stringify({ error: error.message }), { status: 500, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
      }
      etat[source] = data?.[0]?.derniere_synchro ?? null;
    }
    return new Response(JSON.stringify({ etat }), { headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
  }

  const outlookUrl = Deno.env.get("OUTLOOK_ICS_URL");
  const gmailUrl = Deno.env.get("GMAIL_ICS_URL");

  const summary: Record<string, any> = {};
  const diagnostics: Record<string, any[]> = {};

  for (const [source, url] of [["outlook", outlookUrl], ["gmail", gmailUrl]] as const) {
    const diag: any[] = [];
    diagnostics[source] = diag;
    if (!url) { summary[source] = { count: 0, error: "URL non configurée" }; continue; }
    try {
      const icsText = await fetchIcs(url);
      const deadline = debutRequete + BUDGET_MS;
      const { slots: slotsBruts, tronque, nbVevents } = extractBusySlots(icsText, source, deadline, diag);
      const { deduped: slots, doublons } = dedupeSlots(slotsBruts);
      // Rafraîchi à chaque passage, même quand aucun rendez-vous n'a changé.
      const maintenant = new Date().toISOString();
      for (const s of slots) s.derniere_synchro = maintenant;

      const { data: existantes } = await supabase.from("orga_creneaux_agenda").select("id, uid_evenement, date_debut").eq("source", source);
      const slotsAvecUid = slots.filter((s) => s.uid_evenement !== null);
      const slotsSansUid = slots.filter((s) => s.uid_evenement === null);

      if (slotsAvecUid.length > 0) {
        const { error } = await supabase.from("orga_creneaux_agenda").upsert(slotsAvecUid, { onConflict: "source,uid_evenement,date_debut" });
        if (error) throw error;
      }
      if (slotsSansUid.length > 0) {
        const { error } = await supabase.from("orga_creneaux_agenda").insert(slotsSansUid);
        if (error) throw error;
      }
      if (!tronque) {
        const cle = (uid: string | null, debut: string) => `${uid ?? ""}|${new Date(debut).getTime()}`;
        const clesActuelles = new Set(slots.map((s) => cle(s.uid_evenement, s.date_debut)));
        const idsObsoletes = (existantes ?? []).filter((e: any) => !clesActuelles.has(cle(e.uid_evenement, e.date_debut))).map((e: any) => e.id);
        if (idsObsoletes.length > 0) await supabase.from("orga_creneaux_agenda").delete().in("id", idsObsoletes);
      }

      summary[source] = { count: slots.length, tronque, nb_vevents: nbVevents, doublons_retires: doublons };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      summary[source] = { count: 0, error: message };
      diag.push({ etape: "exception_globale", erreur: message });
    }
  }

  return new Response(JSON.stringify({ synced_at: new Date().toISOString(), summary, diagnostics }), {
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
});
