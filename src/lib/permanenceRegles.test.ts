import { describe, it, expect } from 'vitest';
import { diffPermanences, extrairePermanences, planifierSynchro, type AffectationCreneau } from './permanenceRegles';

const aff = (collaborateurId: string, jour: string, creneau: 'M' | 'T' | 'S'): AffectationCreneau => ({ collaborateurId, jour, creneau });

describe('extrairePermanences', () => {
  it('ne garde que PER-M / PER-T / PER-S et les convertit en créneau', () => {
    const r = extrairePermanences([
      { collaborateurId: 'a', jour: '2026-11-23', poste: 'PER-M' },
      { collaborateurId: 'a', jour: '2026-11-24', poste: 'M' },
      { collaborateurId: 'b', jour: '2026-11-23', poste: 'PER-T' },
      { collaborateurId: 'c', jour: '2026-11-25', poste: 'PER-S' },
      { collaborateurId: 'c', jour: '2026-11-26', poste: 'R' },
    ]);
    expect(r).toEqual([aff('a', '2026-11-23', 'M'), aff('b', '2026-11-23', 'T'), aff('c', '2026-11-25', 'S')]);
  });
});

describe('diffPermanences', () => {
  it('liste les permanences retirées ou changées de créneau', () => {
    const avant = [aff('a', 'J1', 'M'), aff('b', 'J1', 'S'), aff('c', 'J2', 'T')];
    const apres = [aff('a', 'J1', 'M'), aff('b', 'J1', 'T')]; // b : S → T ; c : retiré
    expect(diffPermanences(avant, apres).aLiberer).toEqual([aff('b', 'J1', 'S'), aff('c', 'J2', 'T')]);
  });

  it('rien à libérer si rien n\'a changé', () => {
    const l = [aff('a', 'J1', 'M')];
    expect(diffPermanences(l, l).aLiberer).toEqual([]);
  });
});

describe('planifierSynchro', () => {
  it('attribue le créneau et déclare le membre', () => {
    const r = planifierSynchro([aff('a', 'J1', 'M')], [], []);
    expect(r.ecritures).toEqual([{ collaborateurId: 'a', jour: 'J1', poste: 'M' }]);
    expect(r.membres).toEqual(['a']);
    expect(r.conflits).toEqual([]);
  });

  it('est idempotent : ne réécrit pas une ligne déjà correcte', () => {
    const r = planifierSynchro([aff('a', 'J1', 'M')], [], [{ collaborateur_id: 'a', jour: 'J1', poste: 'M' }]);
    expect(r.ecritures).toEqual([]);
  });

  it('libère un créneau retiré (retour à Repos) seulement si la ligne vaut encore ce créneau', () => {
    const existantes = [
      { collaborateur_id: 'a', jour: 'J1', poste: 'M' },
      { collaborateur_id: 'b', jour: 'J1', poste: 'T' }, // modifié à la main entre-temps : ne pas toucher
    ];
    const r = planifierSynchro([], [aff('a', 'J1', 'M'), aff('b', 'J1', 'S')], existantes);
    expect(r.ecritures).toEqual([{ collaborateurId: 'a', jour: 'J1', poste: 'R' }]);
  });

  it('un changement de créneau PER-M → PER-S met à jour la ligne sans la libérer', () => {
    const r = planifierSynchro([aff('a', 'J1', 'S')], [aff('a', 'J1', 'M')], [{ collaborateur_id: 'a', jour: 'J1', poste: 'M' }]);
    expect(r.ecritures).toEqual([{ collaborateurId: 'a', jour: 'J1', poste: 'S' }]);
  });

  it('libère l\'ancien titulaire manuel du créneau (un seul titulaire par créneau)', () => {
    const r = planifierSynchro([aff('a', 'J1', 'M')], [], [{ collaborateur_id: 'x', jour: 'J1', poste: 'M' }]);
    expect(r.ecritures).toContainEqual({ collaborateurId: 'x', jour: 'J1', poste: 'R' });
    expect(r.ecritures).toContainEqual({ collaborateurId: 'a', jour: 'J1', poste: 'M' });
  });

  it('signale deux permanences identiques le même jour sans libérer aucune des deux', () => {
    const r = planifierSynchro([aff('a', 'J1', 'M'), aff('b', 'J1', 'M')], [], []);
    expect(r.conflits).toEqual([{ jour: 'J1', creneau: 'M', collaborateurIds: ['a', 'b'] }]);
    expect(r.ecritures.map(e => e.poste)).toEqual(['M', 'M']);
  });

  it('aucune permanence ni libération → aucune écriture', () => {
    expect(planifierSynchro([], [], [])).toEqual({ ecritures: [], membres: [], conflits: [] });
  });
});
