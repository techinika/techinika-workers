type AssetRef = { url?: string | null } | null | undefined;

export type CompanyWithAsset = {
  logo_url?: string | null;
  image_ref?: string | null;
  asset?: AssetRef | AssetRef[];
};

export type SpeakerWithAsset = {
  asset?: AssetRef | AssetRef[];
  company?: CompanyWithAsset | null;
};

export const COMPANY_WITH_LOGO_SELECT = "*, asset:assets!image_ref(url)";
export const SPEAKER_WITH_ASSETS_SELECT =
  "*, company:featured_startups(*, asset:assets!image_ref(url)), asset:assets!image_ref(url)";

function firstAsset(asset: AssetRef | AssetRef[]): AssetRef {
  return Array.isArray(asset) ? asset[0] : asset;
}

export function assetUrl(asset: AssetRef | AssetRef[]): string | null {
  const url = firstAsset(asset)?.url;
  return typeof url === "string" && url ? url : null;
}

function looksLikeUrl(value: unknown): value is string {
  return typeof value === "string" && /^(https?:\/\/|\/)/i.test(value.trim());
}

export function resolveCompanyLogo<T extends CompanyWithAsset>(company: T): T {
  const fallback = assetUrl(company.asset) || (looksLikeUrl(company.image_ref) ? company.image_ref.trim() : null);
  return { ...company, logo_url: company.logo_url || fallback || null };
}

export function resolveSpeakerAssets<T extends SpeakerWithAsset>(speaker: T): T {
  return {
    ...speaker,
    asset: { url: assetUrl(speaker.asset) },
    company: speaker.company ? resolveCompanyLogo(speaker.company) : speaker.company,
  };
}
