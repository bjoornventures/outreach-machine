import type { docs_v1 } from 'googleapis'

/**
 * Structured content block schema. Claude emits an array of these inside
 * <concept_blocks>…</concept_blocks>, which we then translate into Google
 * Docs API batchUpdate requests so the body of a template-based Doc can be
 * populated with properly styled headings, paragraphs, and bullets.
 */
export type Block =
  | { type: 'title'; text: string }
  | { type: 'subtitle'; text: string }
  | { type: 'h1'; text: string }
  | { type: 'h2'; text: string }
  | { type: 'h3'; text: string }
  | { type: 'p'; text: string }
  | { type: 'ul'; items: string[] }

const NAMED_STYLE: Record<Block['type'], string> = {
  title: 'TITLE',
  subtitle: 'SUBTITLE',
  h1: 'HEADING_1',
  h2: 'HEADING_2',
  h3: 'HEADING_3',
  p: 'NORMAL_TEXT',
  ul: 'NORMAL_TEXT',
}

/** Styling captured from the template's named-style definitions. */
export type NamedStylesMap = Map<
  string,
  {
    textStyle: docs_v1.Schema$TextStyle
    paragraphStyle: docs_v1.Schema$ParagraphStyle
  }
>

/**
 * Extract the JSON array inside a named tag (e.g. `concept_blocks`,
 * `humanized_blocks`). Tolerates leading/trailing whitespace, Markdown code
 * fences, a missing closing tag (response truncated), and a missing opening
 * tag (Claude forgot the wrapper) by falling back to the first top-level
 * JSON array found in the response.
 */
export function parseBlocksFromTag(
  claudeResponse: string,
  tagName: string
): Block[] {
  let raw = ''

  // Try strict match first: <tag>…</tag>
  const strictRe = new RegExp(`<${tagName}>([\\s\\S]*?)<\\/${tagName}>`)
  const strictMatch = claudeResponse.match(strictRe)
  if (strictMatch) {
    raw = strictMatch[1]
  } else {
    // Open tag without close tag (truncation)
    const openRe = new RegExp(`<${tagName}>([\\s\\S]*)$`)
    const openMatch = claudeResponse.match(openRe)
    if (openMatch) {
      raw = openMatch[1]
    } else {
      // No tags at all — fall back to first JSON array in the response.
      const arrayMatch = claudeResponse.match(/\[[\s\S]*\]/)
      if (!arrayMatch) {
        throw new Error(
          `Claude response did not contain <${tagName}>…</${tagName}> or any JSON array`
        )
      }
      raw = arrayMatch[0]
    }
  }

  raw = raw.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()

  // If the JSON was truncated mid-array, try to repair by trimming back to
  // the last complete object and closing the bracket.
  const repaired = repairTruncatedJsonArray(raw)

  let parsed: unknown
  try {
    parsed = JSON.parse(repaired)
  } catch (err) {
    throw new Error(
      `Failed to parse <${tagName}> JSON: ${err instanceof Error ? err.message : String(err)}`
    )
  }

  if (!Array.isArray(parsed)) {
    throw new Error(`<${tagName}> must contain a JSON array`)
  }

  const blocks: Block[] = []
  for (const [i, item] of parsed.entries()) {
    if (!item || typeof item !== 'object') {
      throw new Error(`Block ${i} is not an object`)
    }
    const rec = item as Record<string, unknown>
    const type = rec.type
    if (type === 'h1' || type === 'h2' || type === 'h3' || type === 'p') {
      if (typeof rec.text !== 'string') {
        throw new Error(`Block ${i} (${type}) is missing string "text"`)
      }
      blocks.push({ type, text: rec.text })
    } else if (type === 'ul') {
      if (!Array.isArray(rec.items) || !rec.items.every((x) => typeof x === 'string')) {
        throw new Error(`Block ${i} (ul) is missing string[] "items"`)
      }
      blocks.push({ type: 'ul', items: rec.items as string[] })
    } else {
      throw new Error(`Block ${i} has unknown type: ${String(type)}`)
    }
  }

  return blocks
}

/** Shorthand for Claude's initial concept output. */
export function parseConceptBlocks(claudeResponse: string): Block[] {
  return parseBlocksFromTag(claudeResponse, 'concept_blocks')
}

/**
 * If a JSON array is truncated (no closing `]`), trim back to the last
 * complete top-level object and append `]`. Returns the original string if
 * it already looks complete or if repair isn't obvious.
 */
function repairTruncatedJsonArray(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed.startsWith('[')) return trimmed
  if (trimmed.endsWith(']')) return trimmed

  // Walk forward tracking brace depth, ignoring string contents. Remember the
  // last index where depth returned to 0 *at the top level of the array*.
  let depth = 0
  let inString = false
  let escape = false
  let lastCompleteObjectEnd = -1

  for (let i = 0; i < trimmed.length; i++) {
    const c = trimmed[i]
    if (escape) {
      escape = false
      continue
    }
    if (inString) {
      if (c === '\\') escape = true
      else if (c === '"') inString = false
      continue
    }
    if (c === '"') {
      inString = true
      continue
    }
    if (c === '{' || c === '[') depth++
    else if (c === '}' || c === ']') {
      depth--
      // Top-level object inside the array ends when depth returns to 1
      // (the outer array itself is depth 0→1 at its opening bracket).
      if (depth === 1 && c === '}') {
        lastCompleteObjectEnd = i
      }
    }
  }

  if (lastCompleteObjectEnd === -1) return trimmed
  return trimmed.slice(0, lastCompleteObjectEnd + 1) + ']'
}

/**
 * Local sanitizer: strips em-dashes and en-dashes used as punctuation even
 * if the humanize pass missed one. Replaces " — " with ", " (safer than a
 * sentence break), standalone em-dashes mid-word with a regular hyphen.
 */
export function sanitizeHumanText(s: string): string {
  return s
    .replace(/\s+—\s+/g, ', ')
    .replace(/\s+–\s+/g, ', ')
    .replace(/—/g, '-')
    .replace(/–/g, '-')
}

export function sanitizeBlocks(blocks: Block[]): Block[] {
  return blocks.map((b) => {
    if (b.type === 'ul') {
      return { type: 'ul', items: b.items.map(sanitizeHumanText) }
    }
    return { ...b, text: sanitizeHumanText(b.text) }
  })
}

interface ParagraphPlan {
  text: string // without trailing newline
  namedStyle: string
  blockType: Block['type']
  isBullet: boolean
  boldRanges: Array<[number, number]> // ranges within `text`
}

/**
 * Parse inline `**bold**` markdown into plain text + bold ranges.
 * Stars used standalone are left untouched.
 */
function parseInlineBold(raw: string): { text: string; boldRanges: Array<[number, number]> } {
  const boldRanges: Array<[number, number]> = []
  const re = /\*\*([\s\S]+?)\*\*/g
  let text = ''
  let cursor = 0
  let match: RegExpExecArray | null
  while ((match = re.exec(raw)) !== null) {
    text += raw.slice(cursor, match.index)
    const start = text.length
    text += match[1]
    boldRanges.push([start, text.length])
    cursor = match.index + match[0].length
  }
  text += raw.slice(cursor)
  return { text, boldRanges }
}

function blocksToParagraphs(blocks: Block[]): ParagraphPlan[] {
  const paragraphs: ParagraphPlan[] = []
  for (const block of blocks) {
    if (block.type === 'ul') {
      for (const item of block.items) {
        const { text, boldRanges } = parseInlineBold(item)
        paragraphs.push({
          text,
          namedStyle: NAMED_STYLE.ul,
          blockType: 'ul',
          isBullet: true,
          boldRanges,
        })
      }
    } else {
      const { text, boldRanges } = parseInlineBold(block.text)
      paragraphs.push({
        text,
        namedStyle: NAMED_STYLE[block.type],
        blockType: block.type,
        isBullet: false,
        boldRanges,
      })
    }
  }
  return paragraphs
}

/**
 * Translate a list of blocks into Docs API batchUpdate requests that insert
 * the fully-styled content starting at `insertIndex`.
 *
 * If `namedStyles` is provided (from the template's own `namedStyles` config
 * plus merged direct formatting from visible paragraphs), each inserted
 * paragraph is explicitly styled with the captured textStyle + paragraphStyle
 * for its semantic level, so fonts/sizes/weights/colors/borders match the
 * template exactly regardless of Docs' inheritance quirks.
 *
 * Callers are responsible for sanitising AI-generated text before passing it
 * here (the prepended title/subtitle may legitimately contain characters
 * the sanitiser would mangle).
 */
export function blocksToDocsRequests(
  blocks: Block[],
  insertIndex: number,
  options?: {
    namedStyles?: NamedStylesMap
    /** Deprecated — sanitisation is now the caller's responsibility. */
    skipSanitize?: boolean
  }
): docs_v1.Schema$Request[] {
  void options?.skipSanitize
  const paragraphs = blocksToParagraphs(blocks)
  if (paragraphs.length === 0) return []

  let concat = ''
  const offsets: Array<{ start: number; end: number; newlineIndex: number }> = []
  for (const p of paragraphs) {
    const start = concat.length
    concat += p.text
    const end = concat.length
    const newlineIndex = concat.length
    concat += '\n'
    offsets.push({ start, end, newlineIndex })
  }

  const requests: docs_v1.Schema$Request[] = []

  // 1. Insert the entire body at once.
  requests.push({
    insertText: { location: { index: insertIndex }, text: concat },
  })

  const textStyleFields = [
    'bold',
    'italic',
    'underline',
    'fontSize',
    'weightedFontFamily',
    'foregroundColor',
  ]

  const paragraphStyleFields = [
    'namedStyleType',
    'alignment',
    'lineSpacing',
    'spaceAbove',
    'spaceBelow',
    'borderBottom',
    'indentStart',
    'indentFirstLine',
    'keepWithNext',
  ]

  // 2. Paragraph styles (per paragraph) from captured template styles.
  for (let i = 0; i < paragraphs.length; i++) {
    const p = paragraphs[i]
    const o = offsets[i]
    const captured = options?.namedStyles?.get(p.namedStyle)

    const paragraphStyle: docs_v1.Schema$ParagraphStyle = {
      namedStyleType: p.namedStyle,
      ...(captured?.paragraphStyle ?? {}),
    }

    requests.push({
      updateParagraphStyle: {
        range: {
          startIndex: insertIndex + o.start,
          endIndex: insertIndex + o.newlineIndex + 1,
        },
        paragraphStyle,
        fields: paragraphStyleFields.join(','),
      },
    })
  }

  // 3. Group consecutive bullet paragraphs and apply bullets once per run.
  let runStart: number | null = null
  for (let i = 0; i <= paragraphs.length; i++) {
    const isBullet = i < paragraphs.length && paragraphs[i].isBullet
    if (isBullet && runStart === null) runStart = i
    if (!isBullet && runStart !== null) {
      const first = offsets[runStart]
      const last = offsets[i - 1]
      requests.push({
        createParagraphBullets: {
          range: {
            startIndex: insertIndex + first.start,
            endIndex: insertIndex + last.newlineIndex + 1,
          },
          bulletPreset: 'BULLET_DISC_CIRCLE_SQUARE',
        },
      })
      runStart = null
    }
  }

  // 4. Text styles per paragraph from captured template styles.
  for (let i = 0; i < paragraphs.length; i++) {
    const p = paragraphs[i]
    const o = offsets[i]
    const captured = options?.namedStyles?.get(p.namedStyle)
    const textStyle: docs_v1.Schema$TextStyle = { ...(captured?.textStyle ?? {}) }

    if (Object.keys(textStyle).length > 0) {
      requests.push({
        updateTextStyle: {
          range: {
            startIndex: insertIndex + o.start,
            endIndex: insertIndex + o.newlineIndex + 1,
          },
          textStyle,
          fields: textStyleFields.join(','),
        },
      })
    }
  }

  // 5. Apply bold ranges within paragraphs.
  for (let i = 0; i < paragraphs.length; i++) {
    const p = paragraphs[i]
    const o = offsets[i]
    for (const [bStart, bEnd] of p.boldRanges) {
      if (bEnd <= bStart) continue
      requests.push({
        updateTextStyle: {
          range: {
            startIndex: insertIndex + o.start + bStart,
            endIndex: insertIndex + o.start + bEnd,
          },
          textStyle: { bold: true },
          fields: 'bold',
        },
      })
    }
  }

  return requests
}
