/**
 * Which parts of CoreTools are Premium, and what the locked screen says
 * about them. The account server decides whether an account HAS Premium;
 * this list only decides which tools ask.
 */

export type PremiumFeature = "authenticator" | "credentials" | "codec";

export interface PremiumFeatureInfo {
  name: string;
  tagline: string;
  benefits: string[];
  /** A vault tool: people may already keep data in it on this device. */
  holdsData: boolean;
}

export const PREMIUM_FEATURES: Record<PremiumFeature, PremiumFeatureInfo> = {
  authenticator: {
    name: "Authenticator",
    tagline: "Two-factor codes for every account, encrypted on your device.",
    benefits: [
      "TOTP, HOTP, Steam and Blizzard codes, with QR scanning",
      "Encrypted vault (Argon2id + AES-256-GCM) with Windows Hello unlock",
      "End-to-end encrypted Google Drive backup and restore",
      "Imports and exports Authenticator-extension backups",
    ],
    holdsData: true,
  },
  credentials: {
    name: "Credential-Manager",
    tagline: "Your logins in the same encrypted vault, organized in spaces.",
    benefits: [
      "Passwords, notes, tags and owners, split into spaces",
      "Copy gated by Windows Hello, kept out of clipboard history",
      "Trash with restore and a tamper-evident activity log",
      "Encrypted backup files and Google Drive backup",
    ],
    holdsData: true,
  },
  codec: {
    name: "Codec",
    tagline: "Encode, decode, hash, encrypt and inspect — all on your device.",
    benefits: [
      "Base64, URL, hex and Unicode, with live output and Swap",
      "SHA-256 / SHA-512 / MD5 / bcrypt, and AES-256 encryption",
      "JWT decoder, JSON tree, hex dumps and a file-type-aware Base64 inspector",
      "Files by drop or picker, tool search, pins and shortcuts",
    ],
    holdsData: false,
  },
};

export function isPremiumFeature(tab: string): tab is PremiumFeature {
  return tab in PREMIUM_FEATURES;
}
