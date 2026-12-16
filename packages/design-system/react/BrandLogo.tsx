import { brand, designSystemAsset } from "../index.js";

/** The same upstream symbol and product wordmark in every application entry. */
export function BrandLogo({ compact = false, variant = "product" }: { compact?: boolean; variant?: "product" | "editor" | "motion" }) {
  if (variant === "motion") {
    return <span className="motion-studio-lockup" data-compact={compact || undefined}>
      <img src={designSystemAsset(brand.motionStudio.mark)} alt="" />
      <span>{brand.motionStudio.name}</span>
    </span>;
  }
  return <span role="img" aria-label={variant === "editor" ? brand.editorName : brand.productName} data-brand={variant} className={`motion-brand-lockup${compact ? " motion-brand-lockup--responsive" : ""}`} />;
}
