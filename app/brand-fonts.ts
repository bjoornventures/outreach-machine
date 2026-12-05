import localFont from "next/font/local";

// The Bjoorn Ventures kit on what prospects and clients see (projects/brand-kits/bjoorn-ventures/brand.json, the same as yourbrand.example): Archivo, with
// JetBrains Mono for the small labels. The files are in app/fonts (Google Fonts' latin variable woff2, which covers åäö): the build used to fetch them from
// Google and failed three times on 4 Nov 2026 with "next/font/google queries have exactly one entry", so now it needs nothing from outside.
const archivo = localFont({ src: "./fonts/archivo-latin.woff2", weight: "100 900", variable: "--f-archivo", display: "swap" });
const mono = localFont({ src: "./fonts/jetbrains-mono-latin.woff2", weight: "100 800", variable: "--f-mono", display: "swap" });
export const brandFonts = `${archivo.variable} ${mono.variable}`;
