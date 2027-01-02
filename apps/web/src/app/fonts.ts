import localFont from "next/font/local";

/** Both are SIL Open Font License files served by the app itself; see the licences in `./fonts`. */
export const sans = localFont({
  src: "./fonts/instrument-sans.woff2",
  weight: "400 700",
  variable: "--font-sans",
});

export const serif = localFont({
  src: "./fonts/instrument-serif-italic.woff2",
  weight: "400",
  style: "italic",
  variable: "--font-serif",
});
