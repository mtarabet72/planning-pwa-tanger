-- Ajout du poste INV (Inventaire de nuit) dans tous les plannings : rayons, encadrement et permanence/direction.
-- Rétrocompatible : les valeurs existantes (y compris PER-M / PER-T / PER-S de l'encadrement) restent valides.

BEGIN;

ALTER TABLE public.planning_lignes
  DROP CONSTRAINT IF EXISTS poste_valide,
  ADD CONSTRAINT poste_valide CHECK (poste = ANY (ARRAY['M','T','S','R','C','MAL','AT','FOR','HN','FE','JR','INV']));

ALTER TABLE public.planning_encadrement_lignes
  DROP CONSTRAINT IF EXISTS poste_enc_valide,
  ADD CONSTRAINT poste_enc_valide CHECK (poste = ANY (ARRAY['M','T','S','R','C','MAL','AT','FOR','HN','FE','JR','INV','PER-M','PER-T','PER-S']));

ALTER TABLE public.permanence_lignes
  DROP CONSTRAINT IF EXISTS poste_perm_valide,
  ADD CONSTRAINT poste_perm_valide CHECK (poste = ANY (ARRAY['M','T','S','R','C','MAL','AT','FOR','HN','FE','JR','INV']));

COMMIT;
