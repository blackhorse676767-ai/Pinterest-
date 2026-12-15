export interface ImageModelOption {
  id: string;
  label: string;
  supportsReferenceImage: boolean;
  tierNote: string;
}

export const CLOUDFLARE_MODEL_OPTIONS: ImageModelOption[] = [
  {
    id: '',
    label: 'Auto (Env var or FLUX.2 Klein 4B → FLUX.1 Schnell fallback)',
    supportsReferenceImage: true,
    tierNote: 'Auto',
  },
  {
    id: '@cf/black-forest-labs/flux-2-klein-4b',
    label: 'FLUX.2 Klein 4B (klein) — Free Tier + Reference Image (~162 Neurons/img)',
    supportsReferenceImage: true,
    tierNote: 'Free + Ref',
  },
  {
    id: '@cf/black-forest-labs/flux-1-schnell',
    label: 'FLUX.1 Schnell — Free Tier Best (~150+ imgs/day)',
    supportsReferenceImage: false,
    tierNote: 'Free Tier',
  },
  {
    id: '@cf/leonardo/phoenix-1.0',
    label: 'Leonardo Phoenix 1.0 — Free Tier (Text + Vision)',
    supportsReferenceImage: false,
    tierNote: 'Free Tier',
  },
  {
    id: '@cf/leonardo/lucid-origin',
    label: 'Leonardo Lucid Origin — Free Tier (High Detail)',
    supportsReferenceImage: false,
    tierNote: 'Free Tier',
  },
  {
    id: '@cf/black-forest-labs/flux-2-klein-9b',
    label: 'FLUX.2 Klein 9B — Workers Paid Plan (Native Ref Image)',
    supportsReferenceImage: true,
    tierNote: 'Paid Plan',
  },
  {
    id: '@cf/black-forest-labs/flux-2-dev',
    label: 'FLUX.2 Dev — Workers Paid Plan (Native Ref Image)',
    supportsReferenceImage: true,
    tierNote: 'Paid Plan',
  },
];

export const POLLINATIONS_MODEL_OPTIONS: ImageModelOption[] = [
  {
    id: '',
    label: 'Auto (Klein Ref Image → FLUX fallback)',
    supportsReferenceImage: true,
    tierNote: 'Auto',
  },
  {
    id: 'flux',
    label: 'FLUX.1 Schnell (flux) — Free Tier · Lowest Cost',
    supportsReferenceImage: false,
    tierNote: 'Free Tier',
  },
  {
    id: 'zimage',
    label: 'Z-Image Turbo (zimage) — Free Tier · Fast',
    supportsReferenceImage: false,
    tierNote: 'Free Tier',
  },
  {
    id: 'klein',
    label: 'FLUX.2 Klein 4B (klein) — Free Tier + Reference Image',
    supportsReferenceImage: true,
    tierNote: 'Free + Ref',
  },
  {
    id: 'kontext',
    label: 'FLUX.1 Kontext Pro (kontext) — Free Tier + Reference Image',
    supportsReferenceImage: true,
    tierNote: 'Free + Ref',
  },
  {
    id: 'microsoft/mai-image-2.7-flash',
    label: 'MAI Image 2.7 Flash — Free Tier + Reference Image',
    supportsReferenceImage: true,
    tierNote: 'Free + Ref',
  },
  {
    id: 'flux-2-flex',
    label: 'FLUX.2 Flex (flux-2-flex) — Free Tier + Reference Image',
    supportsReferenceImage: true,
    tierNote: 'Free + Ref',
  },
  {
    id: 'openmoss/moss-image',
    label: 'Moss Image — Free Tier (Text + Vision)',
    supportsReferenceImage: false,
    tierNote: 'Free Tier',
  },
];
