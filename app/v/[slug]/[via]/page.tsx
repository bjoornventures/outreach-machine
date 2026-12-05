// /v/<slug>/<via>: their value page, from a link that says which platform it went out on (li, ig, em…; lib/press-flow linkFor). The page itself is ../page.tsx.
import ValuePage, { generateMetadata } from "../page";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export { generateMetadata };
export default ValuePage;
