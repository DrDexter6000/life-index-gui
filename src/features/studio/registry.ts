export type OrbitModuleStatus = 'ready' | 'planned';
export type OrbitModuleCategory = 'experience' | 'workbench';
export type OrbitModuleRuntime = 'cli' | 'orbit_ai';

export interface OrbitModuleManifest {
  id: string;
  category: OrbitModuleCategory;
  status: OrbitModuleStatus;
  runtime: OrbitModuleRuntime;
  /** Whether this module is surfaced in the Panel's curated preview band by default. */
  featuredInPanel: boolean;
  /** Deterministic display order within its category. */
  order: number;
  icon: string;
  accentVar: '--color-gold' | '--color-cyan' | '--color-secondary' | '--color-muted';
  titleKey: string;
  descKey: string;
  endgameBriefKey: string;
  route: string;
}

/**
 * Single Source of Truth for all archive workbenches and Orbit AI+ human-centered modules.
 *
 * Adding, reordering, or changing which modules are featured on the Panel requires
 * editing only this registry — Panel Band 2, Panel Band 3, and /studio all render
 * through the same unified OrbitModuleCard mold.
 */
export const ORBIT_MODULE_REGISTRY: readonly OrbitModuleManifest[] = [
  // ── Archive Workbenches (Panel Band 2) ──
  {
    id: 'entity-graph',
    category: 'workbench',
    status: 'planned',
    runtime: 'cli',
    featuredInPanel: true,
    order: 1,
    icon: 'hub',
    accentVar: '--color-secondary',
    titleKey: 'portalEntitiesTitle',
    descKey: 'portalEntitiesDesc',
    endgameBriefKey: 'moduleEntityGraphBrief',
    route: '/maintenance/entities',
  },
  {
    id: 'photo-import',
    category: 'workbench',
    status: 'planned',
    runtime: 'orbit_ai',
    featuredInPanel: true,
    order: 2,
    icon: 'photo_library',
    accentVar: '--color-secondary',
    titleKey: 'modulePhotoImportTitle',
    descKey: 'modulePhotoImportDesc',
    endgameBriefKey: 'modulePhotoImportBrief',
    route: '/studio/photo-import',
  },

  // ── Orbit Studio Experiences (Panel Band 3 featured + full catalog at /studio) ──
  {
    id: 'biography',
    category: 'experience',
    status: 'planned',
    runtime: 'orbit_ai',
    featuredInPanel: true,
    order: 1,
    icon: 'auto_stories',
    accentVar: '--color-gold',
    titleKey: 'moduleBiographyTitle',
    descKey: 'moduleBiographyDesc',
    endgameBriefKey: 'moduleBiographyBrief',
    route: '/studio/biography',
  },
  {
    id: 'reflective-companion',
    category: 'experience',
    status: 'planned',
    runtime: 'orbit_ai',
    featuredInPanel: true,
    order: 2,
    icon: 'self_improvement',
    accentVar: '--color-cyan',
    titleKey: 'moduleCompanionTitle',
    descKey: 'moduleCompanionDesc',
    endgameBriefKey: 'moduleCompanionBrief',
    route: '/studio/reflective-companion',
  },
  {
    id: 'legacy-dialogue',
    category: 'experience',
    status: 'planned',
    runtime: 'orbit_ai',
    featuredInPanel: true,
    order: 3,
    icon: 'diversity_1',
    accentVar: '--color-secondary',
    titleKey: 'moduleLegacyTitle',
    descKey: 'moduleLegacyDesc',
    endgameBriefKey: 'moduleLegacyBrief',
    route: '/studio/legacy-dialogue',
  },
  {
    id: 'annual-echo',
    category: 'experience',
    status: 'planned',
    runtime: 'orbit_ai',
    featuredInPanel: false,
    order: 4,
    icon: 'flare',
    accentVar: '--color-muted',
    titleKey: 'moduleAnnualEchoTitle',
    descKey: 'moduleAnnualEchoDesc',
    endgameBriefKey: 'moduleAnnualEchoBrief',
    route: '/studio/annual-echo',
  },
] as const;

function sortByOrder(items: OrbitModuleManifest[]): OrbitModuleManifest[] {
  return [...items].sort((a, b) => a.order - b.order);
}

export function getPanelWorkbenchModules(): OrbitModuleManifest[] {
  return sortByOrder(
    ORBIT_MODULE_REGISTRY.filter((item) => item.category === 'workbench' && item.featuredInPanel),
  );
}

/**
 * Resolves the curated experience cards shown in Panel Band 3.
 * Supports future user/config override via `preferredIds` without altering layout.
 */
export function getPanelFeaturedExperiences(preferredIds?: readonly string[]): OrbitModuleManifest[] {
  const experiences = ORBIT_MODULE_REGISTRY.filter((item) => item.category === 'experience');
  if (preferredIds && preferredIds.length > 0) {
    const byId = new Map(experiences.map((item) => [item.id, item]));
    const resolved = preferredIds
      .map((id) => byId.get(id))
      .filter((item): item is OrbitModuleManifest => Boolean(item));
    if (resolved.length > 0) return resolved;
  }
  return sortByOrder(experiences.filter((item) => item.featuredInPanel));
}

export function getOrbitModulesByCategory(
  category: OrbitModuleCategory | 'all' = 'all',
): OrbitModuleManifest[] {
  if (category === 'all') {
    return [
      ...sortByOrder(ORBIT_MODULE_REGISTRY.filter((item) => item.category === 'experience')),
      ...sortByOrder(ORBIT_MODULE_REGISTRY.filter((item) => item.category === 'workbench')),
    ];
  }
  return sortByOrder(ORBIT_MODULE_REGISTRY.filter((item) => item.category === category));
}

export function getOrbitModuleById(id: string | undefined): OrbitModuleManifest | undefined {
  if (!id) return undefined;
  return ORBIT_MODULE_REGISTRY.find((item) => item.id === id);
}
