// Which version of the Loom script a person got (9 Nov 2026). Alessandro, 8 Nov: "it's all about split testing". Every Loom is stamped with the version
// that was current when its link was pasted (lib/value-publish.ts), and the Looms tab shows one funnel per version: Looms sent → page opened → Loom
// played → calendar reached → booked.
//
// To change the script: add a line to LOOM_VERSIONS and point LOOM_TEMPLATE_VERSION at it. Looms already recorded keep the version they were made with.

export const LOOM_VERSIONS: Record<string, string> = {
  "v1-garna": "Gärna 20 min (old ending)",
  "v2-dominik": "Straight in, open question (9 Nov)",
};

/** The version every new Loom is stamped with. */
export const LOOM_TEMPLATE_VERSION = "v2-dominik"; // Adam's 9 Nov script in lib/loom-notes.ts

export const loomVersionLabel = (id: string | null | undefined): string => (id ? LOOM_VERSIONS[id] ?? id : "No version");

/**
 * The page that goes with the 9 Nov Loom (Dominik's): the ready bio near the top ("Ny bio ligger under videon"), the line over the calendar under the Loom, and
 * the open question repeated above the bottom calendar. A Loom not recorded yet gets today's version, so its page is built the new way. The v1 pages already
 * sent stay exactly as they went out. A later script has to be added here to keep the new page.
 */
const READY_BIO_PAGES = new Set(["v2-dominik"]);
export const isV2Page = (version: string | null | undefined): boolean => READY_BIO_PAGES.has(version || LOOM_TEMPLATE_VERSION);
