import { supabase } from './supabase';
import { addDays, formatDate } from './dates';
import { lireToutesLesPages } from './pagination';
import { POSTES_PERMANENCE } from './postes';
import {
  extrairePermanences, planifierSynchro,
  type AffectationCreneau, type PlanEcritures,
} from './permanenceRegles';

export { cleAffectation, diffPermanences, extrairePermanences, type AffectationCreneau } from './permanenceRegles';

/**
 * Report automatique des permanences du planning Encadrement (PER-M / PER-T / PER-S) dans le planning
 * Permanence. Idempotent : l'appeler plusieurs fois donne le même état et répare un éventuel décalage.
 * Les règles de calcul sont dans permanenceRegles.ts.
 */

/** Permanences (PER-x) de toute la semaine, tous départements confondus. */
export async function chargerPermanencesEncadrement(semaineDebut: string): Promise<AffectationCreneau[]> {
  const fin = formatDate(addDays(new Date(`${semaineDebut}T00:00:00`), 6));
  const lignes = await lireToutesLesPages((d, f) =>
    supabase.from('planning_encadrement_lignes').select('id, collaborateur_id, jour, poste')
      .in('poste', [...POSTES_PERMANENCE]).gte('jour', semaineDebut).lte('jour', fin).order('id').range(d, f));
  return extrairePermanences(lignes.map(l => ({ collaborateurId: l.collaborateur_id, jour: l.jour, poste: l.poste })));
}

/**
 * Reporte les permanences de la semaine dans le planning Permanence (créé si besoin).
 * À appeler après l'enregistrement d'un planning Encadrement ; `aLiberer` vient de `diffPermanences`.
 */
export async function synchroniserPermanence(semaineDebut: string, aLiberer: AffectationCreneau[], creePar?: string): Promise<PlanEcritures['conflits']> {
  const voulues = await chargerPermanencesEncadrement(semaineDebut);
  if (voulues.length === 0 && aLiberer.length === 0) return [];

  const { data: plan, error: errPlan } = await supabase
    .from('plannings_permanence').select('id').eq('type', 'permanence').eq('semaine_debut', semaineDebut).limit(1).maybeSingle();
  if (errPlan) throw new Error(errPlan.message);

  let planId = plan?.id ?? null;
  if (!planId) {
    if (voulues.length === 0) return []; // rien à libérer dans un planning qui n'existe pas
    const { data, error } = await supabase
      .from('plannings_permanence')
      .upsert({ semaine_debut: semaineDebut, type: 'permanence', created_by: creePar }, { onConflict: 'semaine_debut,type' })
      .select('id').single();
    if (error) throw new Error(error.message);
    planId = data.id;
  }

  const existantes = await lireToutesLesPages((d, f) =>
    supabase.from('permanence_lignes').select('id, collaborateur_id, jour, poste').eq('planning_id', planId).order('id').range(d, f));

  const plan2 = planifierSynchro(voulues, aLiberer, existantes);

  if (plan2.membres.length) {
    const { error } = await supabase.from('permanence_membres')
      .upsert(plan2.membres.map(id => ({ planning_id: planId, collaborateur_id: id })), { onConflict: 'planning_id,collaborateur_id' });
    if (error) throw new Error(error.message);
  }
  if (plan2.ecritures.length) {
    const { error } = await supabase.from('permanence_lignes')
      .upsert(plan2.ecritures.map(e => ({ planning_id: planId, collaborateur_id: e.collaborateurId, jour: e.jour, poste: e.poste })),
        { onConflict: 'planning_id,collaborateur_id,jour' });
    if (error) throw new Error(error.message);
  }
  return plan2.conflits;
}
