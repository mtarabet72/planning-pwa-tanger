-- Ajout des postes PER-M (Permanence Matin), PER-T (Permanence Tranche) et PER-S (Permanence Soir)
-- dans le planning Encadrement uniquement. Rétrocompatible : les valeurs existantes restent valides.
-- Le planning Permanence continue de stocker M / T / S : l'application y reporte automatiquement les PER-x.

BEGIN;

ALTER TABLE public.planning_encadrement_lignes
  DROP CONSTRAINT IF EXISTS poste_enc_valide,
  ADD CONSTRAINT poste_enc_valide CHECK (poste = ANY (ARRAY['M','T','S','R','C','MAL','AT','FOR','HN','FE','JR','PER-M','PER-T','PER-S']));

COMMIT;
