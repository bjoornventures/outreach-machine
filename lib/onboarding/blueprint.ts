import type { docs_v1 } from 'googleapis'
import { google } from 'googleapis'
import {
  blocksToDocsRequests,
  parseConceptBlocks,
  sanitizeBlocks,
  type Block,
  type NamedStylesMap,
} from './blueprint-blocks'
import {
  clearDocBody,
  copyDocToFolder,
  extractDocId,
  readDocPlainText,
  replaceDocPlaceholders,
} from './google-drive'

type Lang = 'sv' | 'en'

export interface GenerateBlueprintOutcome {
  docId: string
  webViewLink: string
  /** Human-readable log the admin can inspect to debug formatting issues. */
  log: string[]
}

export function getBlueprintTemplateId(lang: Lang): string | null {
  const raw =
    lang === 'sv'
      ? process.env.GOOGLE_DRIVE_BLUEPRINT_TEMPLATE_SV
      : process.env.GOOGLE_DRIVE_BLUEPRINT_TEMPLATE_EN
  return extractDocId(raw)
}

const referenceCache = new Map<string, string>()

export async function loadBlueprintReference(lang: Lang): Promise<string> {
  const id = getBlueprintTemplateId(lang)
  if (!id) return ''
  const cached = referenceCache.get(id)
  if (cached) return cached
  const text = await readDocPlainText(id)
  referenceCache.set(id, text)
  return text
}

function getDocsClient() {
  const oauth2 = new google.auth.OAuth2(
    process.env.GOOGLE_OAUTH_CLIENT_ID!,
    process.env.GOOGLE_OAUTH_CLIENT_SECRET!
  )
  oauth2.setCredentials({
    refresh_token: process.env.GOOGLE_OAUTH_REFRESH_TOKEN!,
  })
  return google.docs({ version: 'v1', auth: oauth2 })
}

/**
 * Capture the template's effective paragraph-level typography.
 *
 * Two-phase capture:
 *
 * 1. Read `document.namedStyles` for the baseline definitions of every
 *    named style (TITLE, SUBTITLE, HEADING_1..3, NORMAL_TEXT).
 *
 * 2. Walk the template's visible body paragraphs to overlay direct
 *    formatting on top of the baseline:
 *
 *    - The first visible paragraph → overlay onto **TITLE** (positional).
 *    - The second visible paragraph → overlay onto **SUBTITLE** (positional).
 *      Adam's templates tag the visual title + subtitle as NORMAL_TEXT with
 *      direct large-bold formatting, so we can't rely on `namedStyleType`.
 *    - From the third paragraph onwards, capture direct formatting
 *      per-namedStyleType (first-wins), but:
 *        - Skip NORMAL_TEXT — its baseline (11pt Arial) is what body text
 *          should render as. Capturing direct NORMAL_TEXT overrides would
 *          pollute Claude's body paragraphs with whatever direct formatting
 *          the first mid-body NORMAL_TEXT paragraph happened to have.
 *        - Skip TITLE / SUBTITLE since we already handled them positionally.
 */
async function captureTemplateNamedStyles(docId: string): Promise<NamedStylesMap> {
  const docs = getDocsClient()
  const doc = await docs.documents.get({
    documentId: docId,
    fields: 'namedStyles,body',
  })

  const map: NamedStylesMap = new Map()

  // Phase 1: doc-wide named style definitions.
  const styles = doc.data.namedStyles?.styles ?? []
  for (const s of styles) {
    if (!s.namedStyleType) continue
    map.set(s.namedStyleType, {
      textStyle: { ...(s.textStyle ?? {}) },
      paragraphStyle: { ...(s.paragraphStyle ?? {}) },
    })
  }

  // Phase 2: collect non-empty visible paragraphs in body order.
  const content = doc.data.body?.content ?? []
  const visible: Array<{
    type: string
    paragraphStyle: docs_v1.Schema$ParagraphStyle
    textStyle: docs_v1.Schema$TextStyle
  }> = []
  for (const el of content) {
    const p = el.paragraph
    if (!p?.paragraphStyle?.namedStyleType) continue
    const firstRun = p.elements?.find((e) => {
      const raw = e.textRun?.content ?? ''
      return raw.replace(/\s+/g, '').length > 0
    })
    if (!firstRun) continue
    visible.push({
      type: p.paragraphStyle.namedStyleType,
      paragraphStyle: p.paragraphStyle,
      textStyle: firstRun.textRun?.textStyle ?? {},
    })
  }

  // Positional overlay: first visible paragraph → TITLE, second → SUBTITLE.
  const overlay = (target: string, source: (typeof visible)[number] | undefined) => {
    if (!source) return
    const existing = map.get(target) ?? { textStyle: {}, paragraphStyle: {} }
    map.set(target, {
      paragraphStyle: { ...existing.paragraphStyle, ...source.paragraphStyle },
      textStyle: { ...existing.textStyle, ...source.textStyle },
    })
  }
  overlay('TITLE', visible[0])
  overlay('SUBTITLE', visible[1])

  // Per-namedStyleType overlay for remaining paragraphs (first-wins).
  // Skip TITLE/SUBTITLE (already handled) and NORMAL_TEXT (baseline is correct).
  const seen = new Set<string>(['TITLE', 'SUBTITLE', 'NORMAL_TEXT'])
  for (let i = 2; i < visible.length; i++) {
    const v = visible[i]
    if (seen.has(v.type)) continue
    seen.add(v.type)
    overlay(v.type, v)
  }

  return map
}

/**
 * Run a dedicated humanize pass over the concept blocks. Claude rewrites
 * every text string to strip em-dashes, AI vocabulary, parallelisms, and
 * filler — returning the same JSON shape. Falls back to the original blocks
 * on any parsing failure.
 */
export type OnStep = (
  id: string,
  label: string,
  status: 'running' | 'done' | 'error' | 'skipped',
  detail?: string
) => void | Promise<void>

async function humaniseBlocks(
  blocks: Block[],
  _language: Lang,
  log: string[],
  onStep?: OnStep
): Promise<Block[]> {
  // Humanise pass skipped — the local concept prompt already produces final, in-voice copy.
  log.push(`Humanise skipped — using ${blocks.length} concept blocks as-is`)
  if (onStep) await onStep('concept_humanise', 'Humanise pass', 'skipped')
  return blocks
}

/**
 * Creates the finished Brand Blueprint Google Doc for a client by:
 *   1. Copying the language-specific reference doc into `folderId` so the
 *      new doc inherits page setup, default fonts, header (logo), and footer.
 *   2. Replacing `{{CLIENT_NAME}}` across the doc (including the page header)
 *      so the top black-bar shows the new client's name.
 *   3. Capturing the template's effective typography per named-style level,
 *      merging direct formatting from the first visible paragraph of each type.
 *   4. Clearing all body content from the copy.
 *   5. Running a humanise pass over Claude's concept blocks to strip AI tells.
 *   6. Prepending a title + subtitle and inserting the humanised content with
 *      explicit paragraphStyle + textStyle so it visually matches the template.
 */
export async function generateTemplatedBlueprint(options: {
  templateId: string
  clientName: string
  lang: Lang
  conceptResponse: string
  folderId: string
  onStep?: OnStep
  /** Appended to the doc's file name, e.g. "English brand" when a person has one brand per language. */
  titleSuffix?: string
}): Promise<GenerateBlueprintOutcome> {
  const { templateId, clientName, lang, conceptResponse, folderId, onStep, titleSuffix } = options
  const log: string[] = []

  // 1. Parse initial blocks from Claude's concept output.
  if (onStep) await onStep('concept_parse', 'Parsing concept blocks', 'running')
  const rawBlocks = parseConceptBlocks(conceptResponse)
  log.push(`Parsed ${rawBlocks.length} concept blocks from Claude response`)
  if (onStep) await onStep('concept_parse', 'Parsing concept blocks', 'done', `${rawBlocks.length} blocks`)

  // 2. Humanise pass using the embedded `humanise-text` skill.
  const humanisedBlocks = await humaniseBlocks(rawBlocks, lang, log, onStep)
  // Sanitise em/en dashes only on the AI-generated blocks — prepended
  // title/subtitle below are under our control and must be left alone.
  const sanitisedBlocks = sanitizeBlocks(humanisedBlocks)

  // 3. Copy template into client folder.
  if (onStep) await onStep('concept_copy', 'Copying template doc', 'running')
  const { docId, webViewLink } = await copyDocToFolder(
    templateId,
    titleSuffix ? `Brand Blueprint — ${clientName} (${titleSuffix})` : `Brand Blueprint — ${clientName}`,
    folderId
  )
  log.push(`Copied template doc ${templateId} → ${docId}`)
  if (onStep) await onStep('concept_copy', 'Copying template doc', 'done', docId)

  // 4. Update the page header (and any other {{CLIENT_NAME}} occurrences)
  //    before we clear the body. `replaceAllText` applies to headers, footers,
  //    and body, so the black-bar header now shows the new client's name.
  if (onStep) await onStep('concept_header', 'Updating page header', 'running')
  try {
    await replaceDocPlaceholders(docId, {
      '{{CLIENT_NAME}}': clientName,
    })
    log.push('Replaced {{CLIENT_NAME}} across headers, footers, and body')
    if (onStep) await onStep('concept_header', 'Updating page header', 'done')
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    log.push(`WARN: placeholder replace failed — ${msg}`)
    if (onStep) await onStep('concept_header', 'Updating page header', 'skipped', msg)
  }

  // 5. Capture the template's effective typography per level.
  if (onStep) await onStep('concept_styles', 'Capturing template typography', 'running')
  let namedStyles: NamedStylesMap | undefined
  try {
    namedStyles = await captureTemplateNamedStyles(docId)
    log.push(`Captured ${namedStyles.size} named styles from template`)
    if (onStep) {
      await onStep('concept_styles', 'Capturing template typography', 'done', `${namedStyles.size} named styles`)
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    log.push(`WARN: failed to capture named styles, falling back — ${msg}`)
    if (onStep) await onStep('concept_styles', 'Capturing template typography', 'skipped', msg)
  }

  // 6. Clear the body — headers/footers/page setup remain.
  if (onStep) await onStep('concept_clear', 'Clearing template body', 'running')
  const insertIndex = await clearDocBody(docId)
  log.push(`Cleared body; inserting at index ${insertIndex}`)
  if (onStep) await onStep('concept_clear', 'Clearing template body', 'done')

  // 7. Build the full block list with title + subtitle prepended.
  //    Title label is hardcoded to match Adam's convention across both languages.
  //    Subtitle stays localised via the i18n dictionary.
  const fullBlocks: Block[] = [
    { type: 'title', text: `Brand Blueprint - ${clientName}` },
    { type: 'subtitle', text: (lang === 'sv' ? 'Definierar Varför, Vad, Hur och När' : 'Defines the Why, What, How, and When') },
    ...sanitisedBlocks,
  ]

  // 8. Build Docs API requests. The captured template styles are the only
  //    source of truth for typography — no forced overrides.
  if (onStep) await onStep('concept_insert', 'Inserting styled content', 'running')
  const requests: docs_v1.Schema$Request[] = blocksToDocsRequests(
    fullBlocks,
    insertIndex,
    { namedStyles, skipSanitize: true }
  )

  if (requests.length > 0) {
    const docs = getDocsClient()
    await docs.documents.batchUpdate({
      documentId: docId,
      requestBody: { requests },
    })
    log.push(`Applied ${requests.length} Docs API requests`)
  }
  if (onStep) {
    await onStep(
      'concept_insert',
      'Inserting styled content',
      'done',
      `${requests.length} Docs API ops, ${fullBlocks.length} blocks`
    )
  }

  return { docId, webViewLink, log }
}
