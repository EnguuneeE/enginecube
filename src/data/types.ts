export type MethodId = 'cfop' | 'roux' | 'zz' | 'beginner';

export type SubsetId =
  | 'cfop-f2l'
  | 'cfop-2look-oll'
  | 'cfop-oll'
  | 'cfop-2look-pll'
  | 'cfop-pll'
  | 'roux-2look-cmll'
  | 'roux-cmll'
  | 'roux-lse-eo'
  | 'roux-lse-4c'
  | 'zz-ocll'
  | 'zz-coll'
  | 'zz-pll'
  | 'lbl-core';

export type DiagramMode = 'oll' | 'pll' | 'f2l' | 'cmll' | 'eo' | 'lse' | 'lbl';

export interface AlgCase {
  id: string;
  code: string;       // Short label, e.g. "OLL 33", "T-Perm", "F2L 1"
  name: string;       // Recognition name, e.g. "T-Shape", "Adjacent Swap"
  group: string;      // Category subgroup
  subset: SubsetId;
  method: MethodId;
  diagram: DiagramMode;
  alg: string;        // Primary speedcubing alg
  alts?: string[];    // Alternative common algs
  setup?: string;     // Optional explicit setup; defaults to invertAlg(alg)
  preAuf?: boolean;   // Whether random U pre-AUF is meaningful when drilling
}

export interface SubsetMeta {
  id: SubsetId;
  method: MethodId;
  label: string;
  shortLabel: string;
  diagram: DiagramMode;
  caseCount: number;
}

export interface MethodMeta {
  id: MethodId;
  label: string;
  subsets: SubsetId[];
}
