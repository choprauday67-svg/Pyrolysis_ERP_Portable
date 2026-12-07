/**
 * Stock photography from Unsplash (free licence, https://unsplash.com/license).
 * Only images.unsplash.com photos are used (not Unsplash+). Each entry keeps its
 * page so the source can be checked.
 */
const u = (id: string, w: number) => `https://images.unsplash.com/${id}?auto=format&fit=crop&w=${w}&q=70`;

export const MEDIA = {
  heroTyres: {
    src: (w = 1800) => u("photo-1594819043707-5067b5f45fe1", w),
    alt: "Rows of used tyres stacked in a yard",
    page: "https://unsplash.com/photos/black-and-brown-tire-lot-VCiGWSU8mrA",
  },
  storyTyres: {
    src: (w = 1000) => u("photo-1477823986828-5aff156284aa", w),
    alt: "A dense pile of worn tyres",
    page: "https://unsplash.com/photos/bunch-of-tires-vVLrfAzmWYw",
  },
  oil: {
    src: (w = 800) => u("photo-1558617867-659c667b6809", w),
    alt: "Industrial oil drums lined up",
    page: "https://unsplash.com/s/photos/industrial-oil-barrels",
  },
  carbon: {
    src: (w = 800) => u("photo-1734415646846-c64d73f9f4f3", w),
    alt: "A heap of fine black granules",
    page: "https://unsplash.com/s/photos/black-powder",
  },
  steel: {
    src: (w = 800) => u("photo-1644238017851-21f15062c213", w),
    alt: "Close-up of steel wire strands",
    page: "https://unsplash.com/s/photos/steel-wire-coil",
  },
  plant: {
    src: (w = 1800) => u("photo-1511454493857-0a29f2c023c7", w),
    alt: "An industrial processing plant",
    page: "https://unsplash.com/s/photos/industrial-plant-pipes",
  },
} as const;
