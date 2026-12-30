import { AlgCase, MethodId, MethodMeta, SubsetId, SubsetMeta } from './types';
import { CFOP_2LOOK_OLL, CFOP_2LOOK_PLL, CFOP_F2L, CFOP_OLL, CFOP_PLL } from './cfop';
import { ROUX_2LOOK_CMLL, ROUX_CMLL, ROUX_LSE_4C, ROUX_LSE_EO } from './roux';
import { LBL_CORE, ZZ_COLL, ZZ_OCLL, ZZ_PLL } from './zz-lbl';

export type { AlgCase, MethodId, MethodMeta, SubsetId, SubsetMeta, DiagramMode } from './types';

export const SUBSET_CASES: Record<SubsetId, AlgCase[]> = {
  'cfop-f2l': CFOP_F2L,
  'cfop-2look-oll': CFOP_2LOOK_OLL,
  'cfop-oll': CFOP_OLL,
  'cfop-2look-pll': CFOP_2LOOK_PLL,
  'cfop-pll': CFOP_PLL,
  'roux-2look-cmll': ROUX_2LOOK_CMLL,
  'roux-cmll': ROUX_CMLL,
  'roux-lse-eo': ROUX_LSE_EO,
  'roux-lse-4c': ROUX_LSE_4C,
  'zz-ocll': ZZ_OCLL,
  'zz-coll': ZZ_COLL,
  'zz-pll': ZZ_PLL,
  'lbl-core': LBL_CORE,
};

export const METHODS: MethodMeta[] = [
  {
    id: 'cfop',
    label: 'CFOP',
    subsets: ['cfop-f2l', 'cfop-2look-oll', 'cfop-oll', 'cfop-2look-pll', 'cfop-pll'],
  },
  {
    id: 'roux',
    label: 'Roux',
    subsets: ['roux-2look-cmll', 'roux-cmll', 'roux-lse-eo', 'roux-lse-4c'],
  },
  {
    id: 'zz',
    label: 'ZZ',
    subsets: ['zz-ocll', 'zz-coll', 'zz-pll'],
  },
  {
    id: 'beginner',
    label: 'Beginner (LBL)',
    subsets: ['lbl-core'],
  },
];

export const SUBSETS: Record<SubsetId, SubsetMeta> = {
  'cfop-f2l': {
    id: 'cfop-f2l',
    method: 'cfop',
    label: 'F2L',
    shortLabel: 'F2L',
    diagram: 'f2l',
    caseCount: CFOP_F2L.length,
  },
  'cfop-2look-oll': {
    id: 'cfop-2look-oll',
    method: 'cfop',
    label: '2-Look OLL',
    shortLabel: '2L OLL',
    diagram: 'oll',
    caseCount: CFOP_2LOOK_OLL.length,
  },
  'cfop-oll': {
    id: 'cfop-oll',
    method: 'cfop',
    label: 'Full OLL',
    shortLabel: 'OLL',
    diagram: 'oll',
    caseCount: CFOP_OLL.length,
  },
  'cfop-2look-pll': {
    id: 'cfop-2look-pll',
    method: 'cfop',
    label: '2-Look PLL',
    shortLabel: '2L PLL',
    diagram: 'pll',
    caseCount: CFOP_2LOOK_PLL.length,
  },
  'cfop-pll': {
    id: 'cfop-pll',
    method: 'cfop',
    label: 'Full PLL',
    shortLabel: 'PLL',
    diagram: 'pll',
    caseCount: CFOP_PLL.length,
  },
  'roux-2look-cmll': {
    id: 'roux-2look-cmll',
    method: 'roux',
    label: '2-Look CMLL',
    shortLabel: '2L CMLL',
    diagram: 'cmll',
    caseCount: ROUX_2LOOK_CMLL.length,
  },
  'roux-cmll': {
    id: 'roux-cmll',
    method: 'roux',
    label: 'Full CMLL',
    shortLabel: 'CMLL',
    diagram: 'cmll',
    caseCount: ROUX_CMLL.length,
  },
  'roux-lse-eo': {
    id: 'roux-lse-eo',
    method: 'roux',
    label: 'LSE EO (4a)',
    shortLabel: 'LSE EO',
    diagram: 'eo',
    caseCount: ROUX_LSE_EO.length,
  },
  'roux-lse-4c': {
    id: 'roux-lse-4c',
    method: 'roux',
    label: 'LSE 4c (M-Slice)',
    shortLabel: 'LSE 4c',
    diagram: 'lse',
    caseCount: ROUX_LSE_4C.length,
  },
  'zz-ocll': {
    id: 'zz-ocll',
    method: 'zz',
    label: 'OCLL',
    shortLabel: 'OCLL',
    diagram: 'oll',
    caseCount: ZZ_OCLL.length,
  },
  'zz-coll': {
    id: 'zz-coll',
    method: 'zz',
    label: 'COLL',
    shortLabel: 'COLL',
    diagram: 'cmll',
    caseCount: ZZ_COLL.length,
  },
  'zz-pll': {
    id: 'zz-pll',
    method: 'zz',
    label: 'PLL',
    shortLabel: 'PLL',
    diagram: 'pll',
    caseCount: ZZ_PLL.length,
  },
  'lbl-core': {
    id: 'lbl-core',
    method: 'beginner',
    label: 'Layer-by-Layer',
    shortLabel: 'LBL',
    diagram: 'lbl',
    caseCount: LBL_CORE.length,
  },
};

export function getSubsetCases(subset: SubsetId): AlgCase[] {
  return SUBSET_CASES[subset] ?? [];
}

export function getSubsetGroups(subset: SubsetId): string[] {
  const seen = new Set<string>();
  const groups: string[] = [];
  for (const c of getSubsetCases(subset)) {
    if (!seen.has(c.group)) {
      seen.add(c.group);
      groups.push(c.group);
    }
  }
  return groups;
}

export function getMethodSubsets(method: MethodId): SubsetMeta[] {
  const m = METHODS.find((x) => x.id === method);
  if (!m) return [];
  return m.subsets.map((s) => SUBSETS[s]);
}
