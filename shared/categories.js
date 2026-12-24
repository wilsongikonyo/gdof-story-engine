// The seven GDOF programme categories. Single source for the Worker and the
// frontend; the database table story_categories holds the same slugs (seeded
// by the initial migration) and is what PostgreSQL validates against.
export const CATEGORIES = [
  { slug: 'food-security-family-support', name: 'Food Security & Family Support', short: 'Food Security' },
  { slug: 'education-bursaries', name: 'Education & Bursaries', short: 'Education' },
  { slug: 'youth-entrepreneurship', name: 'Youth Entrepreneurship', short: 'Youth Enterprise' },
  { slug: 'employment-livelihoods', name: 'Employment & Livelihoods', short: 'Livelihoods' },
  { slug: 'community-development', name: 'Community Development', short: 'Community' },
  { slug: 'emergency-relief', name: 'Emergency Relief', short: 'Emergency Relief' },
  { slug: 'animal-rescue-welfare', name: 'Animal Rescue & Welfare', short: 'Animal Welfare' },
];

export const CATEGORY_SLUGS = CATEGORIES.map((item) => item.slug);

export function categoryName(slug) {
  return CATEGORIES.find((item) => item.slug === slug)?.name || 'GDOF Story';
}
