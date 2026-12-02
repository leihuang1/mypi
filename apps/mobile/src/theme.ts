import { Platform } from "react-native";

// Restrained, high-clarity dark palette inspired by modern developer tools.
export const colors = {
  bg: "#090b0f",
  surface: "#11141b",
  surfaceRaised: "#171c26",
  surfaceHover: "#1d2330",
  surfaceSunken: "#0c0e14",
  border: "#1e2430",
  borderStrong: "#2b3344",

  text: "#eceff4",
  textSecondary: "#c4cbd6",
  textMuted: "#8d96a6",
  textFaint: "#5f6878",

  accent: "#5b8def",
  accentSoft: "rgba(91, 141, 239, 0.14)",
  accentBorder: "rgba(91, 141, 239, 0.32)",
  accentText: "#9cbcf9",
  onAccent: "#ffffff",

  success: "#3bc98b",
  successSoft: "rgba(59, 201, 139, 0.12)",
  successBorder: "rgba(59, 201, 139, 0.28)",

  warning: "#e5a93c",
  warningSoft: "rgba(229, 169, 60, 0.12)",
  warningBorder: "rgba(229, 169, 60, 0.30)",

  danger: "#e5605a",
  dangerSoft: "rgba(229, 96, 90, 0.12)",
  dangerBorder: "rgba(229, 96, 90, 0.30)",
  dangerText: "#f7aba6",
};

export const radius = { xs: 6, sm: 8, md: 12, lg: 16, pill: 999 };

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24 };

// Minimum comfortable touch target (Material / HIG).
export const touch = 44;

export const font = {
  micro: 11,
  caption: 12,
  small: 13,
  body: 15,
  title: 17,
  heading: 22,
};

export const MONO_FONT = Platform.select({
  ios: "Menlo",
  android: "monospace",
  default: "monospace",
});
