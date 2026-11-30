import { CRENEAU_DE_PERMANENCE, estPostePermanence, type Creneau } from './postes';

/**
 * Règles pures du report automatique des permanences du planning Encadrement (postes PER-M / PER-T /
 * PER-S) vers le planning Permanence : la personne y apparaît le même jour sur le créneau Matin /
 * Tranche / Soir. Aucun accès réseau → testable avec Vitest (permanenceRegles.test.ts) ; l'application
 * dans Supabase est dans permanenceSync.ts.
 */

export interface AffectationCreneau {
  collaborateurId: string;
  jour: string;
  creneau: Creneau;
}

export const cleAffectation = (a: { collaborateurId: string; jour: string }) => `${a.collaborateurId}|${a.jour}`;

/** Ne garde que les cellules PER-x d'une grille d'encadrement et les traduit en créneau de permanence. */
export function extrairePermanences(cellules: Iterable<{ collaborateurId: string; jour: string; poste: string }>): AffectationCreneau[] {
  const out: AffectationCreneau[] = [];
  for (const c of cellules) {
    if (estPostePermanence(c.poste)) out.push({ collaborateurId: c.collaborateurId, jour: c.jour, creneau: CRENEAU_DE_PERMANENCE[c.poste] });
  }
  return out;
}

/** Permanences présentes avant l'enregistrement mais plus après (à libérer dans le planning Permanence). */
export function diffPermanences(avant: AffectationCreneau[], apres: AffectationCreneau[]): { aLiberer: AffectationCreneau[] } {
  const reste = new Set(apres.map(a => `${cleAffectation(a)}|${a.creneau}`));
  return { aLiberer: avant.filter(a => !reste.has(`${cleAffectation(a)}|${a.creneau}`)) };
}

export interface LignePermanence { collaborateur_id: string; jour: string; poste: string }

export interface PlanEcritures {
  /** Lignes permanence_lignes à écrire (upsert) : un créneau attribué, ou 'R' pour libérer. */
  ecritures: { collaborateurId: string; jour: string; poste: string }[];
  /** Collaborateurs à déclarer membres du planning Permanence. */
  membres: string[];
  /** Créneaux tenus par plusieurs personnes en permanence le même jour (plusieurs PER identiques). */
  conflits: { jour: string; creneau: Creneau; collaborateurIds: string[] }[];
}

/**
 * Calcule ce qu'il faut écrire dans le planning Permanence.
 * @param voulues     toutes les permanences de la semaine, tous départements confondus (source de vérité)
 * @param aLiberer    permanences retirées lors de cet enregistrement
 * @param existantes  lignes actuelles du planning Permanence pour la semaine
 */
export function planifierSynchro(
  voulues: AffectationCreneau[],
  aLiberer: AffectationCreneau[],
  existantes: LignePermanence[],
): PlanEcritures {
  const actuel = new Map(existantes.map(l => [cleAffectation({ collaborateurId: l.collaborateur_id, jour: l.jour }), l.poste]));
  const voulu = new Map(voulues.map(v => [cleAffectation(v), v.creneau]));
  const ecritures = new Map<string, { collaborateurId: string; jour: string; poste: string }>();

  // 1. Libération : seulement si la ligne vaut encore le créneau retiré (on ne touche pas à une modification manuelle)
  for (const l of aLiberer) {
    const k = cleAffectation(l);
    if (!voulu.has(k) && actuel.get(k) === l.creneau) ecritures.set(k, { collaborateurId: l.collaborateurId, jour: l.jour, poste: 'R' });
  }

  // 2. Attribution du créneau
  for (const v of voulues) {
    const k = cleAffectation(v);
    if (actuel.get(k) !== v.creneau) ecritures.set(k, { collaborateurId: v.collaborateurId, jour: v.jour, poste: v.creneau });
  }

  // 3. Un créneau n'a qu'un titulaire dans le planning Permanence : l'ancien titulaire (affectation manuelle,
  //    non issue d'une permanence d'encadrement) est libéré, comme le fait déjà l'écran Permanence.
  for (const l of existantes) {
    if (l.poste !== 'M' && l.poste !== 'T' && l.poste !== 'S') continue;
    const k = cleAffectation({ collaborateurId: l.collaborateur_id, jour: l.jour });
    const prend = voulues.some(v => v.jour === l.jour && v.creneau === l.poste && v.collaborateurId !== l.collaborateur_id);
    if (prend && !voulu.has(k) && !ecritures.has(k)) ecritures.set(k, { collaborateurId: l.collaborateur_id, jour: l.jour, poste: 'R' });
  }

  // Conflits : plusieurs permanences identiques le même jour
  const parCreneau = new Map<string, { jour: string; creneau: Creneau; collaborateurIds: string[] }>();
  for (const v of voulues) {
    const k = `${v.jour}|${v.creneau}`;
    const g = parCreneau.get(k) ?? { jour: v.jour, creneau: v.creneau, collaborateurIds: [] };
    g.collaborateurIds.push(v.collaborateurId);
    parCreneau.set(k, g);
  }
  const conflits = [...parCreneau.values()].filter(g => g.collaborateurIds.length > 1);

  return { ecritures: [...ecritures.values()], membres: [...new Set(voulues.map(v => v.collaborateurId))], conflits };
}
