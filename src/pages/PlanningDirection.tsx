import { useState, useEffect, useRef } from 'react';
import { ChevronLeft, ChevronRight, Save, Loader2, Printer, FileText, Shield, Crown, Search, Plus, X, Settings, Clock } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { purgerLignesOrphelines } from '../lib/planningLignes';
import { chargerPermanencesEncadrement, cleAffectation } from '../lib/permanenceSync';
import { useAuth } from '../context/AuthContext';
import { useAssistant } from '../context/AssistantContext';
import { useToast } from '../context/ToastContext';
import jsPDF from 'jspdf';
import * as XLSX from 'xlsx';
import { getLundi, addDays, formatDate, formatDisplay, formatDisplayLong, getNumeroSemaine, JOURS } from '../lib/dates';
import { type Poste, POSTES_CYCLE, POSTES_SPECIAUX, POSTES_TOUS, POSTE_STYLE, POSTE_LABEL, POSTE_FILL } from '../lib/postes';

type TabType = 'permanence' | 'direction';

// Structure des créneaux de permanence (les horaires sont configurables, voir état `horaires`)
const CRENEAU_LABEL: Record<'M' | 'T' | 'S', string> = { M: 'Matin', T: 'Tranche', S: 'Soir' };
const CRENEAU_ORDRE: ('M' | 'T' | 'S')[] = ['M', 'T', 'S'];
const CRENEAU_DOT: Record<'M' | 'T' | 'S', string> = {
  M: 'bg-amber-500', T: 'bg-blue-500', S: 'bg-indigo-900',
};
const CRENEAU_BORDER: Record<'M' | 'T' | 'S', string> = {
  M: 'border-l-amber-500', T: 'border-l-blue-500', S: 'border-l-indigo-900',
};
const HORAIRES_DEFAUT: Record<'M' | 'T' | 'S', { debut: string; fin: string }> = {
  M: { debut: '07:00', fin: '14:30' },
  T: { debut: '14:30', fin: '22:00' },
  S: { debut: '15:30', fin: '23:00' },
};

const LONG_PRESS_MS = 500;

interface Collaborateur {
  id: string;
  nom: string;
  prenom: string;
  rayonNom?: string;
  depNom?: string;
}

type Grille = Record<string, Record<string, Poste>>;

export default function PlanningDirection() {
  const { profile } = useAuth();
  const { runCheck } = useAssistant();
  const { toast } = useToast();
  const [activeTab, setActiveTab] = useState<TabType>('permanence');
  const [semaine, setSemaine] = useState<Date>(getLundi(new Date()));
  const jours = Array.from({ length: 7 }, (_, i) => addDays(semaine, i));
  const numSemaine = getNumeroSemaine(semaine);
  const semaineLabel = `S${numSemaine} — ${formatDisplay(semaine)} au ${formatDisplay(addDays(semaine, 6))}`;

  const [posteMenu, setPosteMenu] = useState<{ colId: string; jour: string; kind: TabType } | null>(null);
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressTriggered = useRef(false);

  // --- PERMANENCE STATE ---
  const [permPlanningId, setPermPlanningId] = useState<string | null>(null);
  const [permMembres, setPermMembres] = useState<Collaborateur[]>([]);
  const [permGrille, setPermGrille] = useState<Grille>({});
  const [permLoading, setPermLoading] = useState(false);
  const [permSaving, setPermSaving] = useState(false);
  const [permSaved, setPermSaved] = useState(false);
  const [showAddMembre, setShowAddMembre] = useState(false);
  const [allCollabs, setAllCollabs] = useState<Collaborateur[]>([]);
  const [searchMembre, setSearchMembre] = useState('');
  const [permVue, setPermVue] = useState<'jour' | 'grille'>('jour');
  const [slotPicker, setSlotPicker] = useState<{ dateStr: string; poste: 'M' | 'T' | 'S' } | null>(null);
  const [searchSlot, setSearchSlot] = useState('');
  // Permanences reportées depuis le planning Encadrement (PER-M / PER-T / PER-S) : clé « collaborateur|jour » → créneau.
  // Ces cases ne se modifient que dans le planning Encadrement (source), sinon elles seraient écrasées à son prochain enregistrement.
  const [verrous, setVerrous] = useState<Record<string, 'M' | 'T' | 'S'>>({});
  const estVerrouille = (colId: string, jour: string) => !!verrous[cleAffectation({ collaborateurId: colId, jour })];
  const MSG_VERROU = 'Cette permanence vient du planning Encadrement (PER-M / PER-T / PER-S) : modifiez-la dans le planning Encadrement.';

  // --- HORAIRES DES CRÉNEAUX (configurable, change selon la saison) ---
  const [horaires, setHoraires] = useState<Record<'M' | 'T' | 'S', { debut: string; fin: string }>>(HORAIRES_DEFAUT);
  const [showHoraires, setShowHoraires] = useState(false);
  const [horairesDraft, setHorairesDraft] = useState<Record<'M' | 'T' | 'S', { debut: string; fin: string }>>(HORAIRES_DEFAUT);
  const [horairesSaving, setHorairesSaving] = useState(false);

  useEffect(() => { loadHoraires(); }, []);

  async function loadHoraires() {
    const { data } = await supabase.from('permanence_horaires').select('poste, heure_debut, heure_fin');
    if (data && data.length) {
      const h = { ...HORAIRES_DEFAUT };
      for (const row of data as { poste: 'M' | 'T' | 'S'; heure_debut: string; heure_fin: string }[]) {
        h[row.poste] = { debut: row.heure_debut, fin: row.heure_fin };
      }
      setHoraires(h);
    }
  }

  function openHorairesEditor() {
    setHorairesDraft(horaires);
    setShowHoraires(true);
  }

  async function handleSaveHoraires() {
    setHorairesSaving(true);
    const rows = CRENEAU_ORDRE.map(p => ({ poste: p, heure_debut: horairesDraft[p].debut, heure_fin: horairesDraft[p].fin }));
    await supabase.from('permanence_horaires').upsert(rows, { onConflict: 'poste' });
    setHoraires(horairesDraft);
    setHorairesSaving(false);
    setShowHoraires(false);
  }

  // --- DIRECTION STATE ---
  const [dirCollabs, setDirCollabs] = useState<Collaborateur[]>([]);
  const [dirGrille, setDirGrille] = useState<Grille>({});
  const [dirLoading, setDirLoading] = useState(false);
  const [dirSaving, setDirSaving] = useState(false);
  const [dirSaved, setDirSaved] = useState(false);

  useEffect(() => {
    if (activeTab === 'permanence') loadPermanence();
    else loadDirection();
  }, [activeTab, semaine]);

  // ===== PERMANENCE =====
  async function loadPermanence() {
    setPermLoading(true);
    setPermGrille({});
    setPermPlanningId(null);
    setPermMembres([]);
    setVerrous({});

    const debut = formatDate(semaine);
    let membresCharges: Collaborateur[] = [];
    let grilleChargee: Grille = {};
    const { data: plan } = await supabase
      .from('plannings_permanence').select('id').eq('semaine_debut', debut).eq('type', 'permanence').single();

    if (plan) {
      setPermPlanningId(plan.id);
      const { data: membresRaw } = await supabase
        .from('permanence_membres').select('collaborateur_id, collaborateurs(nom, prenom, rayons(nom))')
        .eq('planning_id', plan.id);

      // Cf. Departements.tsx : `collaborateurs`/`rayons` sont déduits comme des tableaux par le
      // générateur de types pour ces relations imbriquées, alors que PostgREST renvoie un objet
      // unique (many-to-one).
      type MembreRow = { collaborateur_id: string; collaborateurs: { nom: string; prenom: string; rayons: { nom: string } | null } | null };
      const membres: Collaborateur[] = ((membresRaw ?? []) as unknown as MembreRow[]).map(m => ({
        id: m.collaborateur_id, nom: m.collaborateurs?.nom ?? '', prenom: m.collaborateurs?.prenom ?? '',
        rayonNom: m.collaborateurs?.rayons?.nom ?? '—',
      }));
      membresCharges = membres;
      setPermMembres(membres);

      const { data: lignes } = await supabase
        .from('permanence_lignes').select('*').eq('planning_id', plan.id);
      const g: Grille = {};
      for (const l of lignes ?? []) {
        if (!g[l.collaborateur_id]) g[l.collaborateur_id] = {};
        g[l.collaborateur_id][l.jour] = l.poste as Poste;
      }
      grilleChargee = g;
      setPermGrille(g);
    }

    // Permanences du planning Encadrement (PER-x) : toujours affichées sur le bon créneau, même si le report
    // automatique n'a pas encore pu être enregistré (elles sont écrites à l'enregistrement de cet écran).
    try {
      const permanences = await chargerPermanencesEncadrement(debut);
      if (permanences.length) {
        const v: Record<string, 'M' | 'T' | 'S'> = {};
        const g: Grille = { ...grilleChargee };
        for (const p of permanences) {
          v[cleAffectation(p)] = p.creneau;
          g[p.collaborateurId] = { ...g[p.collaborateurId], [p.jour]: p.creneau };
        }
        const connus = new Set(membresCharges.map(m => m.id));
        const manquants = [...new Set(permanences.map(p => p.collaborateurId))].filter(id => !connus.has(id));
        let membres = membresCharges;
        if (manquants.length) {
          const { data: cols } = await supabase.from('collaborateurs').select('id, nom, prenom, rayons(nom)').in('id', manquants);
          const ajoutes = ((cols ?? []) as unknown as { id: string; nom: string; prenom: string; rayons: { nom: string } | null }[])
            .map(c => ({ id: c.id, nom: c.nom, prenom: c.prenom, rayonNom: c.rayons?.nom ?? '—' }));
          membres = [...membresCharges, ...ajoutes];
        }
        setPermMembres(membres);
        setPermGrille(g);
        setVerrous(v);
      }
    } catch (err) {
      console.error('Permanences du planning Encadrement non chargées :', err);
    }
    setPermLoading(false);
  }

  async function loadAllCollabs() {
    const { data, error } = await supabase
      .from('collaborateurs')
      .select('id, nom, prenom, fonction, rayons(nom)')
      .eq('actif', true)
      .in('fonction', ['chef_rayon', 'chef_departement'])
      .order('nom');
    if (error) {
      console.error('Erreur chargement collaborateurs (permanence) :', error);
      toast.error(`Impossible de charger la liste des collaborateurs :\n${error.message}`);
      return;
    }
    setAllCollabs(((data ?? []) as unknown as { id: string; nom: string; prenom: string; rayons: { nom: string } | null }[]).map(c => ({ id: c.id, nom: c.nom, prenom: c.prenom, rayonNom: c.rayons?.nom ?? '—' })));
  }

  async function ensurePermPlanning(): Promise<string | null> {
    if (permPlanningId) return permPlanningId;
    const debut = formatDate(semaine);
    const { data } = await supabase
      .from('plannings_permanence')
      .upsert({ semaine_debut: debut, type: 'permanence', created_by: profile?.id }, { onConflict: 'semaine_debut,type' })
      .select('id').single();
    const pid = data?.id ?? null;
    setPermPlanningId(pid);
    return pid;
  }

  async function handleAddMembre(c: Collaborateur) {
    const pid = await ensurePermPlanning();
    if (!pid) return;
    await supabase.from('permanence_membres').upsert({ planning_id: pid, collaborateur_id: c.id }, { onConflict: 'planning_id,collaborateur_id' });
    setPermMembres(prev => [...prev, c]);
    setPermGrille(prev => ({ ...prev, [c.id]: Object.fromEntries(jours.map(j => [formatDate(j), 'R' as Poste])) }));
  }

  async function handleRemoveMembre(id: string) {
    if (jours.some(j => estVerrouille(id, formatDate(j)))) { toast.info(MSG_VERROU); return; }
    if (!permPlanningId) return;
    await supabase.from('permanence_membres').delete().eq('planning_id', permPlanningId).eq('collaborateur_id', id);
    await supabase.from('permanence_lignes').delete().eq('planning_id', permPlanningId).eq('collaborateur_id', id);
    setPermMembres(prev => prev.filter(m => m.id !== id));
  }

  function setPermPoste(colId: string, jour: string, poste: Poste) {
    if (estVerrouille(colId, jour)) { toast.info(MSG_VERROU); return; }
    setPermGrille(prev => ({ ...prev, [colId]: { ...prev[colId], [jour]: poste } }));
    setPermSaved(false);
  }

  function cyclePermPoste(colId: string, jour: string) {
    if (estVerrouille(colId, jour)) { toast.info(MSG_VERROU); return; }
    setPermGrille(prev => {
      const current: Poste = prev[colId]?.[jour] ?? 'R';
      const idx = POSTES_CYCLE.indexOf(current);
      const next = idx === -1 ? POSTES_CYCLE[0] : POSTES_CYCLE[(idx + 1) % POSTES_CYCLE.length];
      return { ...prev, [colId]: { ...prev[colId], [jour]: next } };
    });
    setPermSaved(false);
  }

  // Qui est assigné à un créneau (Matin/Tranche/Soir) un jour donné
  function getAssigne(dateStr: string, poste: 'M' | 'T' | 'S'): Collaborateur | undefined {
    return permMembres.find(m => permGrille[m.id]?.[dateStr] === poste);
  }

  // Assigne un membre à un créneau pour un jour (libère automatiquement l'ancien titulaire)
  function assignSlot(dateStr: string, poste: 'M' | 'T' | 'S', collaborateurId: string) {
    const titulaire = getAssigne(dateStr, poste);
    if (estVerrouille(collaborateurId, dateStr) || (titulaire && titulaire.id !== collaborateurId && estVerrouille(titulaire.id, dateStr))) {
      toast.info(MSG_VERROU);
      setSlotPicker(null);
      return;
    }
    setPermGrille(prev => {
      const next: Grille = { ...prev };
      for (const m of permMembres) {
        if (next[m.id]?.[dateStr] === poste && m.id !== collaborateurId) {
          next[m.id] = { ...next[m.id], [dateStr]: 'R' };
        }
      }
      next[collaborateurId] = { ...next[collaborateurId], [dateStr]: poste };
      return next;
    });
    setPermSaved(false);
    setSlotPicker(null);
    setSearchSlot('');
  }

  function clearSlot(dateStr: string, poste: 'M' | 'T' | 'S') {
    const current = getAssigne(dateStr, poste);
    if (!current) return;
    if (estVerrouille(current.id, dateStr)) { toast.info(MSG_VERROU); return; }
    setPermGrille(prev => ({ ...prev, [current.id]: { ...prev[current.id], [dateStr]: 'R' } }));
    setPermSaved(false);
  }

  async function handleSavePermanence() {
    setPermSaving(true);
    try {
      const pid = await ensurePermPlanning();
      if (!pid) { setPermSaving(false); return; }
      // Retire les lignes des collaborateurs absents de la grille avant d'écraser le reste (cf. lib/planningLignes)
      await purgerLignesOrphelines('permanence_lignes', pid, Object.keys(permGrille));
      const lignes = [];
      for (const [colId, jmap] of Object.entries(permGrille)) {
        for (const [jour, poste] of Object.entries(jmap)) {
          lignes.push({ planning_id: pid, collaborateur_id: colId, jour, poste });
        }
      }
      if (lignes.length) {
        const { error } = await supabase.from('permanence_lignes').upsert(lignes, { onConflict: 'planning_id,collaborateur_id,jour' });
        if (error) throw error;
      }
      setPermSaved(true);
      setTimeout(() => setPermSaved(false), 2000);
      void runCheck(semaine);
    } catch (err: any) {
      console.error('[DEBUG permanence] Erreur sauvegarde :', err);
      toast.error(`Erreur lors de la sauvegarde de la permanence :\n${err?.message ?? err}`);
    } finally {
      setPermSaving(false);
    }
  }

  // ===== DIRECTION (Chefs de Département) =====
  async function loadDirection() {
    setDirLoading(true);
    setDirGrille({});

    const { data: cols } = await supabase
      .from('collaborateurs').select('id, nom, prenom, departements(nom)')
      .eq('fonction', 'chef_departement').eq('actif', true).order('nom');

    const colsList: Collaborateur[] = ((cols ?? []) as unknown as { id: string; nom: string; prenom: string; departements: { nom: string } | null }[]).map(c => ({
      id: c.id, nom: c.nom, prenom: c.prenom, depNom: c.departements?.nom ?? '—',
    }));
    setDirCollabs(colsList);

    const debutKey = formatDate(semaine);
    const { data: plan } = await supabase
      .from('plannings_permanence').select('id').eq('semaine_debut', debutKey).eq('type', 'direction').single();

    const g: Grille = {};
    for (const c of colsList) {
      g[c.id] = {};
      for (const j of jours) g[c.id][formatDate(j)] = 'R';
    }

    if (plan) {
      const { data: lignes } = await supabase
        .from('permanence_lignes').select('*').eq('planning_id', plan.id);
      for (const l of lignes ?? []) {
        if (!g[l.collaborateur_id]) g[l.collaborateur_id] = {};
        g[l.collaborateur_id][l.jour] = l.poste as Poste;
      }
    }

    setDirGrille(g);
    setDirLoading(false);
  }

  function setDirPoste(colId: string, jour: string, poste: Poste) {
    setDirGrille(prev => ({ ...prev, [colId]: { ...prev[colId], [jour]: poste } }));
    setDirSaved(false);
  }

  function cycleDirPoste(colId: string, jour: string) {
    setDirGrille(prev => {
      const current: Poste = prev[colId]?.[jour] ?? 'R';
      const idx = POSTES_CYCLE.indexOf(current);
      const next = idx === -1 ? POSTES_CYCLE[0] : POSTES_CYCLE[(idx + 1) % POSTES_CYCLE.length];
      return { ...prev, [colId]: { ...prev[colId], [jour]: next } };
    });
    setDirSaved(false);
  }

  async function handleSaveDirection() {
    setDirSaving(true);
    try {
      const debut = formatDate(semaine);
      const { data, error: errPlanning } = await supabase
        .from('plannings_permanence')
        .upsert({ semaine_debut: debut, type: 'direction', created_by: profile?.id }, { onConflict: 'semaine_debut,type' })
        .select('id').single();
      if (errPlanning) throw errPlanning;
      const pid = data?.id ?? null;
      if (!pid) { setDirSaving(false); return; }

      // Retire les lignes des collaborateurs absents de la grille avant d'écraser le reste (cf. lib/planningLignes)
      await purgerLignesOrphelines('permanence_lignes', pid, Object.keys(dirGrille));
      const lignes = [];
      for (const [colId, jmap] of Object.entries(dirGrille)) {
        for (const [jour, poste] of Object.entries(jmap)) {
          lignes.push({ planning_id: pid, collaborateur_id: colId, jour, poste });
        }
      }
      if (lignes.length) {
        const { error: errLignes } = await supabase.from('permanence_lignes').upsert(lignes, { onConflict: 'planning_id,collaborateur_id,jour' });
        if (errLignes) throw errLignes;
      }
      setDirSaved(true);
      setTimeout(() => setDirSaved(false), 2000);
      void runCheck(semaine);
    } catch (err: any) {
      console.error('[DEBUG direction] Erreur sauvegarde :', err);
      toast.error(`Erreur lors de la sauvegarde du planning direction :\n${err?.message ?? err}`);
    } finally {
      setDirSaving(false);
    }
  }

  // ===== Appui long (partagé) =====
  function handlePressStart(colId: string, jour: string, kind: TabType) {
    longPressTriggered.current = false;
    longPressTimer.current = setTimeout(() => {
      longPressTriggered.current = true;
      setPosteMenu({ colId, jour, kind });
    }, LONG_PRESS_MS);
  }

  function handlePressEnd(colId: string, jour: string, kind: TabType) {
    if (longPressTimer.current) { clearTimeout(longPressTimer.current); longPressTimer.current = null; }
    if (!longPressTriggered.current) {
      if (kind === 'permanence') cyclePermPoste(colId, jour);
      else cycleDirPoste(colId, jour);
    }
  }

  function handlePressCancel() {
    if (longPressTimer.current) { clearTimeout(longPressTimer.current); longPressTimer.current = null; }
  }

  function applyPosteMenuSelection(p: Poste) {
    if (!posteMenu) return;
    if (posteMenu.kind === 'permanence') setPermPoste(posteMenu.colId, posteMenu.jour, p);
    else setDirPoste(posteMenu.colId, posteMenu.jour, p);
    setPosteMenu(null);
  }

  // ===== EXPORTS =====
  function exportPDF(kind: TabType) {
    const isPerm = kind === 'permanence';
    const collabs = isPerm ? permMembres : dirCollabs;
    const grille = isPerm ? permGrille : dirGrille;
    if (!collabs.length) return;

    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    const pageW = 297; const margin = 14;
    const nameColW = 55;
    const colW = (pageW - margin * 2 - nameColW) / 7;
    const color: [number, number, number] = isPerm ? [217, 119, 6] : [220, 38, 38];

    doc.setFillColor(...color);
    doc.rect(0, 0, pageW, 24, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFontSize(15); doc.setFont('helvetica', 'bold');
    doc.text(isPerm ? 'PLANNING DE PERMANENCE' : 'PLANNING CHEFS DE DÉPARTEMENT', margin, 11);
    doc.setFontSize(8); doc.setFont('helvetica', 'normal');
    doc.text(`Marjane Tanger  |  S${numSemaine} — du ${formatDisplayLong(semaine)} au ${formatDisplayLong(addDays(semaine, 6))}`, margin, 19);

    let y = 28;
    const headerH = 9;
    doc.setFillColor(250, 240, 230);
    doc.rect(margin, y, nameColW, headerH, 'F');
    doc.setTextColor(50, 50, 50); doc.setFontSize(8); doc.setFont('helvetica', 'bold');
    doc.text('Collaborateur', margin + 2, y + 6);
    jours.forEach((j, i) => {
      const x = margin + nameColW + i * colW;
      doc.setFillColor(250, 240, 230); doc.rect(x, y, colW, headerH, 'F');
      doc.setFontSize(7.5);
      doc.text(`${JOURS[i]} ${formatDisplay(j)}`, x + colW / 2, y + 6, { align: 'center' });
    });
    y += headerH;

    const rowH = 11;
    collabs.forEach((c, idx) => {
      const bg: [number, number, number] = idx % 2 === 0 ? [255, 255, 255] : [249, 250, 251];
      doc.setFillColor(...bg); doc.rect(margin, y, pageW - margin * 2, rowH, 'F');
      doc.setTextColor(30, 30, 30); doc.setFontSize(8); doc.setFont('helvetica', 'bold');
      doc.text(c.nom, margin + 2, y + 4);
      doc.setFont('helvetica', 'normal'); doc.setFontSize(7); doc.setTextColor(120, 120, 120);
      doc.text(`${c.prenom}${c.rayonNom ? ' — ' + c.rayonNom : ''}${c.depNom ? ' — ' + c.depNom : ''}`, margin + 2, y + 8.5);
      jours.forEach((j, i) => {
        const poste: Poste = grille[c.id]?.[formatDate(j)] ?? 'R';
        const x = margin + nameColW + i * colW;
        doc.setFillColor(...POSTE_FILL[poste]); doc.rect(x + 1, y + 1, colW - 2, rowH - 2, 'F');
        doc.setTextColor(30, 30, 30); doc.setFontSize(poste.length > 1 ? 7 : 9); doc.setFont('helvetica', 'bold');
        doc.text(poste, x + colW / 2, y + 7, { align: 'center' });
      });
      y += rowH;
    });
    doc.setDrawColor(210, 210, 210);
    doc.rect(margin, 28, pageW - margin * 2, y - 28);
    doc.line(margin + nameColW, 28, margin + nameColW, y);
    jours.forEach((_, i) => doc.line(margin + nameColW + i * colW, 28, margin + nameColW + i * colW, y));
    y += 5;
    doc.setFontSize(6.5); doc.setTextColor(100, 100, 100);
    doc.text('M=Matin  T=Tranche  S=Soir  R=Repos  C=Congé  HN=Horaire Normal  MAL=Maladie  AT=Accident Travail  FOR=Formation  FE=Jour Férié  JR=Jour Récupération  INV=Inventaire (nuit)', margin, y);

    doc.save(`${isPerm ? 'permanence' : 'direction'}_S${numSemaine}.pdf`);
  }

  // PDF "Planning de Permanence" — même design que le modèle mensuel de référence, en version hebdomadaire
  const SLOT_COLOR: Record<'M' | 'T' | 'S', [number, number, number]> = {
    M: [217, 119, 6], T: [37, 99, 235], S: [30, 27, 75],
  };

  function exportPermanencePDF() {
    if (!permMembres.length) return;
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const pageW = 210, margin = 12;
    const contentW = pageW - margin * 2;

    // ---- En-tête ----
    const headerH = 26;
    doc.setFillColor(23, 42, 77);
    doc.rect(0, 0, pageW, headerH, 'F');

    doc.setFillColor(255, 255, 255);
    doc.roundedRect(margin, 6, 14, 14, 3, 3, 'F');
    doc.setTextColor(23, 42, 77); doc.setFont('helvetica', 'bold'); doc.setFontSize(11);
    doc.text('m', margin + 7, 15.5, { align: 'center' });

    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold'); doc.setFontSize(12);
    doc.text('Hypermarché Marjane Tanger Medina', margin + 19, 12);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8);
    doc.text('Planning de Permanence', margin + 19, 18);

    doc.setFont('helvetica', 'bold'); doc.setFontSize(13);
    doc.text(`Semaine ${numSemaine}`, pageW - margin, 11, { align: 'right' });
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(210, 220, 235);
    doc.text(`du ${formatDisplayLong(semaine)} au ${formatDisplayLong(addDays(semaine, 6))}`, pageW - margin, 17, { align: 'right' });
    const now = new Date();
    const genDate = now.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
    const genTime = now.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    doc.text(`Généré le ${genDate} à ${genTime}`, pageW - margin, 21.5, { align: 'right' });

    // ---- Tableau ----
    const jourColW = 26;
    const slotColW = (contentW - jourColW) / 3;
    const headerRowH = 9;
    let y = headerH + 6;
    const tableTop = y;

    doc.setFillColor(243, 244, 246);
    doc.rect(margin, y, contentW, headerRowH, 'F');
    doc.setTextColor(110, 110, 110); doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5);
    doc.text('JOUR', margin + 3, y + 6);
    CRENEAU_ORDRE.forEach((poste, i) => {
      const x = margin + jourColW + i * slotColW;
      doc.setFillColor(...SLOT_COLOR[poste]);
      doc.circle(x + 4, y + 4.3, 1.3, 'F');
      doc.setTextColor(90, 90, 90);
      doc.text(CRENEAU_LABEL[poste].toUpperCase(), x + 8, y + 6);
    });
    y += headerRowH;

    const rowH = 22;
    const todayStr = formatDate(new Date());
    jours.forEach((j, di) => {
      const dateStr = formatDate(j);
      const isToday = dateStr === todayStr;
      const bg: [number, number, number] = isToday ? [255, 247, 230] : (di % 2 === 0 ? [255, 255, 255] : [250, 250, 251]);
      doc.setFillColor(...bg); doc.rect(margin, y, contentW, rowH, 'F');

      doc.setTextColor(30, 30, 30); doc.setFont('helvetica', 'bold'); doc.setFontSize(13);
      doc.text(String(j.getDate()), margin + 3, y + 10);
      doc.setFont('helvetica', 'normal'); doc.setFontSize(6.5);
      doc.setTextColor(...(isToday ? [217, 119, 6] as [number, number, number] : [150, 150, 150] as [number, number, number]));
      doc.text(JOURS[di].toUpperCase() + (isToday ? ' · AUJ.' : ''), margin + 3, y + 15);

      CRENEAU_ORDRE.forEach((poste, i) => {
        const x = margin + jourColW + i * slotColW;
        doc.setFillColor(...SLOT_COLOR[poste]);
        doc.rect(x + 1, y + 2.5, 1, rowH - 5, 'F');

        const assigne = permMembres.find(m => permGrille[m.id]?.[dateStr] === poste);
        if (assigne) {
          doc.setTextColor(30, 30, 30); doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5);
          doc.text(`${assigne.nom} ${assigne.prenom}`, x + 4.5, y + 9, { maxWidth: slotColW - 7 });
          doc.setFont('helvetica', 'normal'); doc.setFontSize(7); doc.setTextColor(140, 140, 140);
          doc.text(`${horaires[poste].debut} – ${horaires[poste].fin}`, x + 4.5, y + 15.5);
        } else {
          doc.setFont('helvetica', 'italic'); doc.setFontSize(8); doc.setTextColor(195, 195, 195);
          doc.text('Non assigné', x + 4.5, y + 10);
        }
      });
      y += rowH;
    });

    doc.setDrawColor(228, 228, 228);
    doc.rect(margin, tableTop, contentW, y - tableTop);
    doc.line(margin + jourColW, tableTop, margin + jourColW, y);
    CRENEAU_ORDRE.forEach((_, i) => {
      if (i === 0) return;
      const x = margin + jourColW + i * slotColW;
      doc.line(x, tableTop, x, y);
    });

    // ---- Légende ----
    y += 7;
    doc.setFontSize(7.5); doc.setFont('helvetica', 'normal');
    let lx = margin;
    CRENEAU_ORDRE.forEach(poste => {
      doc.setFillColor(...SLOT_COLOR[poste]);
      doc.circle(lx + 1.2, y - 1, 1.2, 'F');
      doc.setTextColor(100, 100, 100);
      doc.text(`${CRENEAU_LABEL[poste]} (${horaires[poste].debut}–${horaires[poste].fin})`, lx + 4, y);
      lx += 55;
    });
    doc.setFillColor(205, 205, 205);
    doc.circle(lx + 1.2, y - 1, 1.2, 'F');
    doc.text('Non assigné', lx + 4, y);

    doc.save(`permanence_S${numSemaine}.pdf`);
  }

  function exportExcel(kind: TabType) {
    const isPerm = kind === 'permanence';
    const collabs = isPerm ? permMembres : dirCollabs;
    const grille = isPerm ? permGrille : dirGrille;
    if (!collabs.length) return;

    const headers = ['Nom', 'Prénom', isPerm ? 'Rayon' : 'Département', ...jours.map((j, i) => `${JOURS[i]} ${formatDisplay(j)}`)];
    const rows = collabs.map(c => [
      c.nom, c.prenom, isPerm ? c.rayonNom : c.depNom,
      ...jours.map(j => grille[c.id]?.[formatDate(j)] ?? 'R'),
    ]);
    const wsData = [
      [`${isPerm ? 'PLANNING DE PERMANENCE' : 'PLANNING CHEFS DE DÉPARTEMENT'} — S${numSemaine} — du ${formatDisplayLong(semaine)} au ${formatDisplayLong(addDays(semaine, 6))}`],
      [], headers, ...rows,
    ];
    const ws = XLSX.utils.aoa_to_sheet(wsData);
    ws['!cols'] = [{ wch: 16 }, { wch: 14 }, { wch: 16 }, ...jours.map(() => ({ wch: 10 }))];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, isPerm ? 'Permanence' : 'Direction');
    XLSX.writeFile(wb, `${isPerm ? 'permanence' : 'direction'}_S${numSemaine}.xlsx`);
  }

  const filteredCollabs = allCollabs.filter(c =>
    !permMembres.find(m => m.id === c.id) &&
    (c.nom.toLowerCase().includes(searchMembre.toLowerCase()) || c.prenom.toLowerCase().includes(searchMembre.toLowerCase()))
  );

  return (
    <div className="space-y-4">

      <div className="flex gap-2 bg-white rounded-2xl p-1.5 border border-gray-100 w-fit">
        <button
          onClick={() => setActiveTab('permanence')}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium transition ${activeTab === 'permanence' ? 'bg-amber-500 text-white' : 'text-gray-600 hover:bg-gray-100'}`}
        >
          <Shield className="w-4 h-4" /> Permanence
        </button>
        <button
          onClick={() => setActiveTab('direction')}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium transition ${activeTab === 'direction' ? 'bg-red-500 text-white' : 'text-gray-600 hover:bg-gray-100'}`}
        >
          <Crown className="w-4 h-4" /> Chefs de Département
        </button>
      </div>

      <div className="flex flex-col sm:flex-row gap-3 flex-wrap">
        <div className="flex items-center gap-2 bg-white border border-gray-200 rounded-xl px-3 py-2">
          <button onClick={() => setSemaine(d => getLundi(addDays(d, -7)))} className="p-1 hover:bg-gray-100 rounded-lg">
            <ChevronLeft className="w-4 h-4" />
          </button>
          <span className="text-sm font-medium w-40 text-center">{semaineLabel}</span>
          <button onClick={() => setSemaine(d => getLundi(addDays(d, 7)))} className="p-1 hover:bg-gray-100 rounded-lg">
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>

        {activeTab === 'permanence' && (
          <div className="flex gap-2 flex-wrap">
            {permMembres.length > 0 && (
              <div className="flex gap-1 bg-white border border-gray-200 rounded-xl p-1">
                <button
                  onClick={() => setPermVue('jour')}
                  className={`px-3 py-1.5 rounded-lg text-sm font-medium transition ${permVue === 'jour' ? 'bg-amber-500 text-white' : 'text-gray-500 hover:bg-gray-100'}`}
                >
                  Vue Jour
                </button>
                <button
                  onClick={() => setPermVue('grille')}
                  className={`px-3 py-1.5 rounded-lg text-sm font-medium transition ${permVue === 'grille' ? 'bg-amber-500 text-white' : 'text-gray-500 hover:bg-gray-100'}`}
                >
                  Vue Grille
                </button>
              </div>
            )}
            <button
              onClick={openHorairesEditor}
              className="flex items-center gap-2 bg-white border border-gray-200 text-gray-600 px-4 py-2.5 rounded-xl text-sm font-medium hover:bg-gray-50 transition"
            >
              <Settings className="w-4 h-4" /> Horaires
            </button>
            <button
              onClick={() => { setShowAddMembre(true); loadAllCollabs(); }}
              className="flex items-center gap-2 bg-amber-500 text-white px-4 py-2.5 rounded-xl text-sm font-medium hover:bg-amber-600 transition"
            >
              <Plus className="w-4 h-4" /> Ajouter membre
            </button>
            {permMembres.length > 0 && (
              <>
                <button onClick={handleSavePermanence} disabled={permSaving}
                  className="flex items-center gap-2 bg-blue-600 text-white px-4 py-2.5 rounded-xl text-sm font-medium hover:bg-blue-700 disabled:opacity-60 transition">
                  {permSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                  {permSaved ? 'Sauvegardé ✓' : 'Sauvegarder'}
                </button>
                <button onClick={exportPermanencePDF} className="flex items-center gap-2 bg-emerald-600 text-white px-4 py-2.5 rounded-xl text-sm font-medium hover:bg-emerald-700 transition">
                  <Printer className="w-4 h-4" /> PDF
                </button>
                <button onClick={() => exportExcel('permanence')} className="flex items-center gap-2 bg-green-600 text-white px-4 py-2.5 rounded-xl text-sm font-medium hover:bg-green-700 transition">
                  <FileText className="w-4 h-4" /> Excel
                </button>
              </>
            )}
          </div>
        )}

        {activeTab === 'direction' && dirCollabs.length > 0 && (
          <div className="flex gap-2 flex-wrap">
            <button onClick={handleSaveDirection} disabled={dirSaving}
              className="flex items-center gap-2 bg-blue-600 text-white px-4 py-2.5 rounded-xl text-sm font-medium hover:bg-blue-700 disabled:opacity-60 transition">
              {dirSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              {dirSaved ? 'Sauvegardé ✓' : 'Sauvegarder'}
            </button>
            <button onClick={() => exportPDF('direction')} className="flex items-center gap-2 bg-emerald-600 text-white px-4 py-2.5 rounded-xl text-sm font-medium hover:bg-emerald-700 transition">
              <Printer className="w-4 h-4" /> PDF
            </button>
            <button onClick={() => exportExcel('direction')} className="flex items-center gap-2 bg-green-600 text-white px-4 py-2.5 rounded-xl text-sm font-medium hover:bg-green-700 transition">
              <FileText className="w-4 h-4" /> Excel
            </button>
          </div>
        )}
      </div>

      <div className="space-y-1.5">
        <div className="flex flex-wrap gap-1.5">
          {POSTES_CYCLE.map(p => (
            <span key={p} className={`text-xs px-2 py-0.5 rounded-lg border font-medium ${POSTE_STYLE[p]}`}>
              {p} = {POSTE_LABEL[p]}
            </span>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {POSTES_SPECIAUX.map(p => (
            <span key={p} className={`text-xs px-2 py-0.5 rounded-lg border font-medium ${POSTE_STYLE[p]}`}>
              {p} = {POSTE_LABEL[p]}
            </span>
          ))}
          <span className="text-xs text-gray-400 ml-1">(via appui long)</span>
        </div>
      </div>

      {/* PERMANENCE TAB */}
      {activeTab === 'permanence' && (
        permLoading ? (
          <div className="flex justify-center py-16"><Loader2 className="w-6 h-6 text-amber-500 animate-spin" /></div>
        ) : permMembres.length === 0 ? (
          <div className="bg-white rounded-2xl p-10 text-center text-gray-400 text-sm">
            <Shield className="w-8 h-8 mx-auto mb-3 opacity-30" />
            Aucun membre désigné pour la permanence cette semaine.
            <p className="text-xs mt-2">Appuie sur "Ajouter membre" pour désigner les responsables de garde.</p>
          </div>
        ) : permVue === 'jour' ? (
          <div className="bg-white rounded-2xl border border-gray-100 overflow-hidden">
            <div className="bg-slate-900 text-white px-5 py-3 flex items-center justify-between">
              <div>
                <div className="font-semibold text-sm">Planning de Permanence</div>
                <div className="text-slate-300 text-xs">Semaine {numSemaine} — du {formatDisplayLong(semaine)} au {formatDisplayLong(addDays(semaine, 6))}</div>
              </div>
            </div>
            <div className="divide-y divide-gray-100">
              {jours.map((j, i) => {
                const dateStr = formatDate(j);
                const isToday = formatDate(new Date()) === dateStr;
                return (
                  <div key={i} className={`flex flex-col sm:flex-row sm:items-center gap-3 px-5 py-3 ${isToday ? 'bg-amber-50/60' : ''}`}>
                    <div className="w-20 shrink-0 flex sm:block items-center gap-2">
                      <div className="text-lg font-bold text-gray-800 leading-none">{j.getDate()}</div>
                      <div className={`text-[11px] font-medium tracking-wide ${isToday ? 'text-amber-600' : 'text-gray-400'}`}>
                        {JOURS[i].toUpperCase()}{isToday ? ' · AUJ.' : ''}
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 flex-1">
                      {CRENEAU_ORDRE.map(poste => {
                        const assigne = getAssigne(dateStr, poste);
                        const deEncadrement = !!assigne && estVerrouille(assigne.id, dateStr);
                        return (
                          <button
                            key={poste}
                            onClick={() => setSlotPicker({ dateStr, poste })}
                            className={`text-left border border-gray-100 border-l-4 ${CRENEAU_BORDER[poste]} rounded-xl px-3 py-2 hover:bg-gray-50 transition group relative`}
                          >
                            <div className="flex items-center gap-1.5 text-[10px] font-semibold text-gray-400 uppercase tracking-wide mb-0.5">
                              <span className={`w-1.5 h-1.5 rounded-full ${CRENEAU_DOT[poste]}`} />
                              {CRENEAU_LABEL[poste]}
                            </div>
                            {assigne ? (
                              <>
                                <div className="text-sm font-semibold text-gray-800 truncate">{assigne.nom} {assigne.prenom}</div>
                                <div className="text-[11px] text-gray-400">{horaires[poste].debut} – {horaires[poste].fin}</div>
                                {deEncadrement && (
                                  <span className="inline-block mt-1 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-fuchsia-100 text-fuchsia-700">
                                    Depuis Encadrement
                                  </span>
                                )}
                              </>
                            ) : (
                              <div className="text-sm text-gray-300 italic">Non assigné</div>
                            )}
                            {assigne && !deEncadrement && (
                              <span
                                onClick={e => { e.stopPropagation(); clearSlot(dateStr, poste); }}
                                className="absolute top-1.5 right-1.5 p-1 rounded-lg text-gray-300 hover:text-red-500 hover:bg-red-50 opacity-0 group-hover:opacity-100 transition"
                              >
                                <X className="w-3 h-3" />
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="flex flex-wrap items-center gap-4 px-5 py-3 bg-gray-50 border-t border-gray-100 text-[11px] text-gray-500">
              {CRENEAU_ORDRE.map(poste => (
                <span key={poste} className="flex items-center gap-1.5">
                  <span className={`w-2 h-2 rounded-full ${CRENEAU_DOT[poste]}`} /> {CRENEAU_LABEL[poste]} ({horaires[poste].debut}–{horaires[poste].fin})
                </span>
              ))}
              <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-gray-300" /> Non assigné</span>
            </div>
          </div>
        ) : (
          <div className="bg-white rounded-2xl border border-gray-100 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-gray-50 border-b border-gray-100">
                  <tr>
                    <th className="text-left px-4 py-3 font-medium text-gray-500 min-w-40">Collaborateur</th>
                    {jours.map((j, i) => (
                      <th key={i} className="text-center px-2 py-3 font-medium text-gray-500 min-w-12">
                        <div>{JOURS[i]}</div>
                        <div className="text-gray-400 font-normal">{formatDisplay(j)}</div>
                      </th>
                    ))}
                    <th className="px-2 py-3"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-50">
                  {permMembres.map(c => (
                    <tr key={c.id} className="hover:bg-gray-50">
                      <td className="px-4 py-2">
                        <div className="font-medium">{c.nom} {c.prenom}</div>
                        <div className="text-gray-400 text-xs">{c.rayonNom}</div>
                      </td>
                      {jours.map((j, i) => {
                        const dateStr = formatDate(j);
                        const poste: Poste = permGrille[c.id]?.[dateStr] ?? 'R';
                        return (
                          <td key={i} className="px-1 py-2 text-center">
                            <button
                              onMouseDown={() => handlePressStart(c.id, dateStr, 'permanence')}
                              onMouseUp={() => handlePressEnd(c.id, dateStr, 'permanence')}
                              onMouseLeave={handlePressCancel}
                              onTouchStart={() => handlePressStart(c.id, dateStr, 'permanence')}
                              onTouchEnd={() => handlePressEnd(c.id, dateStr, 'permanence')}
                              onTouchCancel={handlePressCancel}
                              onContextMenu={e => e.preventDefault()}
                              title={estVerrouille(c.id, dateStr) ? 'Permanence venant du planning Encadrement' : undefined}
                              className={`w-10 h-8 rounded-lg border font-bold transition select-none hover:opacity-80 ${
                                poste.length > 1 ? 'text-[9px]' : 'text-xs'
                              } ${POSTE_STYLE[poste]} ${estVerrouille(c.id, dateStr) ? 'ring-2 ring-fuchsia-400' : ''}`}>
                              {poste}
                            </button>
                          </td>
                        );
                      })}
                      <td className="px-2 py-2 text-center">
                        <button onClick={() => handleRemoveMembre(c.id)} className="p-1.5 hover:bg-red-50 text-red-400 rounded-lg">
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )
      )}

      {/* DIRECTION TAB */}
      {activeTab === 'direction' && (
        dirLoading ? (
          <div className="flex justify-center py-16"><Loader2 className="w-6 h-6 text-red-500 animate-spin" /></div>
        ) : dirCollabs.length === 0 ? (
          <div className="bg-white rounded-2xl p-10 text-center text-gray-400 text-sm">
            <Crown className="w-8 h-8 mx-auto mb-3 opacity-30" />
            Aucun Chef de Département trouvé.
            <p className="text-xs mt-2">Assigne la fonction "Chef de Département" depuis Administration &gt; Collaborateurs.</p>
          </div>
        ) : (
          <div className="bg-white rounded-2xl border border-gray-100 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-gray-50 border-b border-gray-100">
                  <tr>
                    <th className="text-left px-4 py-3 font-medium text-gray-500 min-w-40">Chef de Département</th>
                    {jours.map((j, i) => (
                      <th key={i} className="text-center px-2 py-3 font-medium text-gray-500 min-w-12">
                        <div>{JOURS[i]}</div>
                        <div className="text-gray-400 font-normal">{formatDisplay(j)}</div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-50">
                  {dirCollabs.map(c => (
                    <tr key={c.id} className="hover:bg-gray-50">
                      <td className="px-4 py-2">
                        <div className="font-medium">{c.nom} {c.prenom}</div>
                        <div className="text-gray-400 text-xs">{c.depNom}</div>
                      </td>
                      {jours.map((j, i) => {
                        const dateStr = formatDate(j);
                        const poste: Poste = dirGrille[c.id]?.[dateStr] ?? 'R';
                        return (
                          <td key={i} className="px-1 py-2 text-center">
                            <button
                              onMouseDown={() => handlePressStart(c.id, dateStr, 'direction')}
                              onMouseUp={() => handlePressEnd(c.id, dateStr, 'direction')}
                              onMouseLeave={handlePressCancel}
                              onTouchStart={() => handlePressStart(c.id, dateStr, 'direction')}
                              onTouchEnd={() => handlePressEnd(c.id, dateStr, 'direction')}
                              onTouchCancel={handlePressCancel}
                              onContextMenu={e => e.preventDefault()}
                              className={`w-10 h-8 rounded-lg border font-bold transition select-none hover:opacity-80 ${
                                poste.length > 1 ? 'text-[9px]' : 'text-xs'
                              } ${POSTE_STYLE[poste]}`}>
                              {poste}
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )
      )}

      {/* Modal ajout membre permanence */}
      {showAddMembre && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-4">
          <div className="bg-white rounded-3xl shadow-2xl w-full max-w-md max-h-[80vh] flex flex-col">
            <div className="flex items-center justify-between p-6 border-b border-gray-100">
              <h3 className="font-semibold text-lg">Ajouter un membre</h3>
              <p className="text-[10px] text-gray-400">[DEBUG] {allCollabs.length} actif(s) chargé(s) · {permMembres.length} déjà membre(s) · {filteredCollabs.length} affiché(s)</p>
              <button onClick={() => { setShowAddMembre(false); setSearchMembre(''); }} className="p-2 hover:bg-gray-100 rounded-xl">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-4">
              <div className="relative">
                <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                <input
                  type="text"
                  placeholder="Rechercher un collaborateur..."
                  value={searchMembre}
                  onChange={e => setSearchMembre(e.target.value)}
                  className="w-full pl-9 pr-4 py-2.5 rounded-xl border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
              </div>
            </div>
            <div className="flex-1 overflow-y-auto px-4 pb-4 space-y-1">
              {filteredCollabs.length === 0 ? (
                <div className="py-4">
                  <p className="text-center text-sm text-gray-400 mb-3">Aucun résultat.</p>
                  <details className="text-xs text-gray-500 border-t border-gray-100 pt-3">
                    <summary className="cursor-pointer text-amber-600 font-medium text-center">
                      [DEBUG] Voir les {allCollabs.length} collaborateurs actifs chargés
                    </summary>
                    <div className="mt-2 max-h-48 overflow-y-auto space-y-0.5">
                      {allCollabs.length === 0 && <p className="text-red-500">Aucun collaborateur actif reçu de Supabase !</p>}
                      {[...allCollabs].sort((a, b) => a.nom.localeCompare(b.nom)).map(c => (
                        <div key={c.id}>{c.nom} {c.prenom}</div>
                      ))}
                    </div>
                  </details>
                </div>
              ) : (
                filteredCollabs.map(c => (
                  <button
                    key={c.id}
                    onClick={() => handleAddMembre(c)}
                    className="w-full flex items-center justify-between px-3 py-2.5 rounded-xl hover:bg-amber-50 transition text-left"
                  >
                    <div>
                      <div className="font-medium text-sm">{c.nom} {c.prenom}</div>
                      <div className="text-xs text-gray-400">{c.rayonNom}</div>
                    </div>
                    <Plus className="w-4 h-4 text-amber-500" />
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal configuration des horaires de permanence */}
      {showHoraires && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-4" onClick={() => setShowHoraires(false)}>
          <div className="bg-white rounded-3xl shadow-2xl w-full max-w-md" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between p-6 border-b border-gray-100">
              <div>
                <h3 className="font-semibold text-lg flex items-center gap-2"><Clock className="w-5 h-5 text-amber-500" /> Horaires de permanence</h3>
                <p className="text-xs text-gray-400 mt-0.5">Modifiable selon la saison — s'applique à tous les plannings à venir.</p>
              </div>
              <button onClick={() => setShowHoraires(false)} className="p-2 hover:bg-gray-100 rounded-xl">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-6 space-y-4">
              {CRENEAU_ORDRE.map(poste => (
                <div key={poste} className={`border border-gray-100 border-l-4 ${CRENEAU_BORDER[poste]} rounded-xl p-4`}>
                  <div className="flex items-center gap-2 text-sm font-semibold text-gray-700 mb-3">
                    <span className={`w-2 h-2 rounded-full ${CRENEAU_DOT[poste]}`} /> {CRENEAU_LABEL[poste]}
                  </div>
                  <div className="flex items-center gap-3">
                    <div className="flex-1">
                      <label className="block text-[11px] text-gray-400 mb-1">Début</label>
                      <input
                        type="time"
                        value={horairesDraft[poste].debut}
                        onChange={e => setHorairesDraft(prev => ({ ...prev, [poste]: { ...prev[poste], debut: e.target.value } }))}
                        className="w-full px-3 py-2 rounded-xl border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500"
                      />
                    </div>
                    <span className="text-gray-300 mt-4">→</span>
                    <div className="flex-1">
                      <label className="block text-[11px] text-gray-400 mb-1">Fin</label>
                      <input
                        type="time"
                        value={horairesDraft[poste].fin}
                        onChange={e => setHorairesDraft(prev => ({ ...prev, [poste]: { ...prev[poste], fin: e.target.value } }))}
                        className="w-full px-3 py-2 rounded-xl border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500"
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <div className="flex gap-2 p-6 pt-0">
              <button onClick={() => setShowHoraires(false)} className="flex-1 py-2.5 rounded-xl border border-gray-200 text-sm font-medium text-gray-600 hover:bg-gray-50 transition">
                Annuler
              </button>
              <button
                onClick={handleSaveHoraires}
                disabled={horairesSaving}
                className="flex-1 flex items-center justify-center gap-2 py-2.5 rounded-xl bg-amber-500 text-white text-sm font-medium hover:bg-amber-600 disabled:opacity-60 transition"
              >
                {horairesSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                Enregistrer
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal assignation créneau (vue Jour) */}
      {slotPicker && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-4" onClick={() => { setSlotPicker(null); setSearchSlot(''); }}>
          <div className="bg-white rounded-3xl shadow-2xl w-full max-w-md max-h-[80vh] flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between p-6 border-b border-gray-100">
              <div>
                <h3 className="font-semibold text-lg">
                  {CRENEAU_LABEL[slotPicker.poste]} — {horaires[slotPicker.poste].debut} – {horaires[slotPicker.poste].fin}
                </h3>
                <p className="text-xs text-gray-400 mt-0.5">
                  {new Date(slotPicker.dateStr + 'T00:00:00').toLocaleDateString('fr-FR', { weekday: 'long', day: '2-digit', month: 'long' })}
                </p>
              </div>
              <button onClick={() => { setSlotPicker(null); setSearchSlot(''); }} className="p-2 hover:bg-gray-100 rounded-xl">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-4">
              <div className="relative">
                <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                <input
                  type="text"
                  placeholder="Rechercher un membre de la permanence..."
                  value={searchSlot}
                  onChange={e => setSearchSlot(e.target.value)}
                  className="w-full pl-9 pr-4 py-2.5 rounded-xl border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
              </div>
            </div>
            <div className="flex-1 overflow-y-auto px-4 pb-4 space-y-1">
              {permMembres
                .filter(c => c.nom.toLowerCase().includes(searchSlot.toLowerCase()) || c.prenom.toLowerCase().includes(searchSlot.toLowerCase()))
                .map(c => {
                  const dejaAssigne = permGrille[c.id]?.[slotPicker.dateStr] === slotPicker.poste;
                  return (
                    <button
                      key={c.id}
                      onClick={() => assignSlot(slotPicker.dateStr, slotPicker.poste, c.id)}
                      className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl transition text-left ${dejaAssigne ? 'bg-amber-50' : 'hover:bg-gray-50'}`}
                    >
                      <div>
                        <div className="font-medium text-sm">{c.nom} {c.prenom}</div>
                        <div className="text-xs text-gray-400">{c.rayonNom}</div>
                      </div>
                      {dejaAssigne && <span className="text-xs font-medium text-amber-600">Assigné ✓</span>}
                    </button>
                  );
                })}
              {permMembres.length === 0 && (
                <p className="text-center text-sm text-gray-400 py-8">Aucun membre. Ajoute d'abord des membres à la permanence.</p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Menu de sélection (appui long) */}
      {posteMenu && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-4" onClick={() => setPosteMenu(null)}>
          <div className="bg-white rounded-3xl shadow-2xl w-full max-w-xs" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between p-5 border-b border-gray-100">
              <h3 className="font-semibold text-sm">Choisir un code</h3>
              <button onClick={() => setPosteMenu(null)} className="p-1.5 hover:bg-gray-100 rounded-lg">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 grid grid-cols-3 gap-2">
              {POSTES_TOUS.map(p => (
                <button
                  key={p}
                  onClick={() => applyPosteMenuSelection(p)}
                  className={`flex flex-col items-center gap-1 py-3 rounded-xl border font-bold transition hover:opacity-80 ${POSTE_STYLE[p]}`}
                >
                  <span className="text-sm">{p}</span>
                  <span className="text-[9px] font-normal leading-tight text-center px-1">{POSTE_LABEL[p]}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
