import type { AssetClass } from "./api";

/** CSS variable (defined in index.css) holding each asset class's colour. */
const VAR: Record<AssetClass, string> = {
  EQUITY: "--cls-equity", FOREIGN_EQUITY: "--cls-foreign", MF_EQUITY: "--cls-mf-equity", MF_DEBT: "--cls-mf-debt",
  GOLD: "--cls-gold", SGB: "--cls-sgb", BOND: "--cls-bond", FD: "--cls-fd", PPF_EPF: "--cls-ppf",
  NPS: "--cls-nps", CRYPTO: "--cls-crypto", OTHER: "--cls-other",
};

export const classColor = (c: AssetClass) => `var(${VAR[c]})`;

/** Tinted pill style: coloured text on a faint wash of the same colour. */
export const classPill = (c: AssetClass) => ({
  color: classColor(c),
  background: `color-mix(in srgb, ${classColor(c)} 14%, transparent)`,
});
