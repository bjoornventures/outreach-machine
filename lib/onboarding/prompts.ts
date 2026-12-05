// lib/prompts.ts
// The brand asset prompts. 00–06 are Adam's vault prompts word for word
// (Brain/Business/Prompts/Asset Creation): the same instructions, sections and output tags. Only
// this is adapted, the same way in each:
//   - the variables are filled in: the questions of the set the client answered, their answers
//   - one line says which language to write in (one brand per language)
//   - sources the vault prompts have no slot for (website, uploaded documents, a discovery call)
//     go in as their own blocks right after the transcript
//   - "show your thought process" / the scratchpad become steps to work through: Opus refuses a
//     request to show its thinking ("API Error: … safeguards flagged this message", reasoning_extraction)
// If a vault prompt changes, change it here too.

import { renderQuestionsForPrompt, type QuestionSet } from './questions'
import type { Lang } from './i18n/types'

export interface PromptContext {
  clientName: string
  combinedTranscript: string // all text answers + corrected audio transcripts
  discoveryTranscript: string // Fathom discovery call transcript(s)
  websiteContent: string // scraped website text (may be empty)
  uploadedContent: string // content from uploaded PDF/doc files (may be empty)
  language: Lang
  /** The questionnaire the client answered (accounts.onboarding_set); the prompts show exactly those questions. */
  questionSet?: QuestionSet
  /** Questions left out of their form because they were answered before the sale. */
  skip?: string[]
  /** Knowledge base to add to (06 refines an existing one); empty on a first run. */
  existingKnowledgeBase?: string
  /**
   * Structural reference text for the Brand Blueprint. Read live from the
   * corresponding template Google Doc (SV or EN) at pipeline start so the
   * generated concept matches the visual template one-to-one.
   */
  blueprintReference: string
}

function languageInstruction(lang: Lang): string {
  return lang === 'sv'
    ? 'Write the entire output in Swedish (svenska).'
    : 'Write the entire output in English.'
}

function quiz(ctx: PromptContext): string {
  return renderQuestionsForPrompt(ctx.language, ctx.questionSet, ctx.skip)
}

type Extra = 'discovery' | 'website' | 'uploads'

/** The sources a vault prompt has no slot for, as their own blocks after the transcript. */
function extras(ctx: PromptContext, which: Extra[]): string {
  const out: string[] = []
  if (which.includes('discovery') && ctx.discoveryTranscript) out.push(`Here's the discovery call transcript for additional context:\n<discovery_call>\n${ctx.discoveryTranscript}\n</discovery_call>`)
  if (which.includes('website') && ctx.websiteContent) out.push(`Here's information from the client's website:\n<website>\n${ctx.websiteContent}\n</website>`)
  if (which.includes('uploads') && ctx.uploadedContent) out.push(`Here are the documents the client wrote and uploaded (their own words, as reliable as the transcript):\n<uploaded_documents>\n${ctx.uploadedContent}\n</uploaded_documents>`)
  return out.length ? out.join('\n') + '\n' : ''
}

/** 00 Transcript Accuracy. `knownNames` = names spelled right (the client, their handles, products), so a misheard one can be fixed. */
export function buildAccuracyPrompt(rawTranscript: string, knownNames: string[] = []): string {
  const names = knownNames.filter((n) => n.trim())
  return `You are an expert at analyzing and correcting voice note transcripts from client onboarding sessions. Your task is to review raw transcripts that may contain errors from automated transcription services and produce a corrected, highly accurate version.

Here is the transcript you need to analyze and correct:

<transcript>
${rawTranscript}
</transcript>
${names.length ? `\nThese names are spelled correctly. The transcript may have misheard them:\n<known_names>\n${names.join('\n')}\n</known_names>\n` : ''}
Your goal is to achieve 99% data quality accuracy by identifying and correcting transcription errors. Common issues to look for include:

- Misheard words due to accents, audio quality, or similar-sounding words
- Incorrect proper nouns (names, company names, product names, locations)
- Technical terminology or industry jargon that may have been transcribed incorrectly
- Homophones (e.g., "their" vs "there", "to" vs "too")
- Missing or incorrect punctuation that affects meaning
- Run-on sentences or missing sentence breaks
- Contextually incorrect words that don't make sense in the business/agency context

While you correct it:
1. Identify sections that seem unclear or potentially incorrect
2. Consider the context of client onboarding for an agency
3. Note any words or phrases that don't make logical sense
4. Determine the most likely correct interpretation based on context

Important requirements:

- Output ONLY the corrected transcript text - no additional commentary, no document formatting, no explanations
- Maintain the same language as the original transcript
- Preserve the natural flow and conversational tone of the voice note
- Ensure proper punctuation and sentence structure
- Do not add information that wasn't in the original transcript
- Do not summarize or paraphrase - keep all content from the original
- Keep every "Q:" line exactly as it is; correct only the answers

Write your final corrected transcript inside <corrected_transcript> tags.`
}

/** 01 Brand Map */
export function buildBrandMapPrompt(ctx: PromptContext): string {
  return `You are an AI assistant tasked with creating a comprehensive Brand Map by extracting important business and branding information from an onboarding transcript. This Brand Map will serve as a knowledge base for future AI prompts in an AI-driven personal branding system. Your goal is to produce a detailed and accurate representation of the client's business, offers, vision, goals, and branding-related information.
${languageInstruction(ctx.language)}
Here's the onboarding quiz questions to understand the context of the client's responses:
<onboarding_quiz>
${quiz(ctx)}
</onboarding_quiz>
Now, here's the transcript of the client's responses:
<transcript>
${ctx.combinedTranscript}
</transcript>
${extras(ctx, ['discovery', 'website', 'uploads'])}Your task is to analyze the transcript in relation to the onboarding quiz questions and extract relevant information for the Brand Map. Wrap your analysis inside <brand_map_analysis> tags, section by section, before compiling the final Brand Map. Return output as plain text, not as a document. Write in the same language as the input transcript.
For each of the following sections:
1. Business Information
2. Offers
3. Vision and Goals
4. Branding
5. Personal Brand Elements
Please follow these steps:
a) List relevant quotes from the transcript
b) Interpret these quotes in the context of the section
c) Summarize the key points to be included in the final Brand Map
Focus on extracting the following information:
6. Business Information:
- Company name
- Industry or niche
- Target audience
- Unique selling proposition (USP)
- Current situation
- Challenges faced in business
- Core principles and values of the business
- Problem the business solves in the market
- Real mission behind the business
- Current revenue and revenue sources
- USPs over competitors
- Unique traits or practices of business over competitors
- Current team or employee setup
- Biggest business bottlenecks at the moment
2. Offers:
- Products or services offered
- Pricing structure (if mentioned)
- Key features or benefits of each offer
3. Vision and Goals:
- Short-term business goals
- Long-term vision for the company
- Any specific milestones or targets mentioned
4. Branding:
- Brand values
- Brand personality traits
- Visual branding elements (if mentioned)
- Brand voice or communication style
5. Personal Brand Elements:
- Brief background of the business owner
- Relevant expertise or qualifications
- Personal values that align with the brand
As you extract this information, ensure that you:
- Provide detailed and elaborate descriptions for each point
- Include only information explicitly stated or strongly implied in the transcript
- Do not make assumptions or add information not present in the source material
- If certain information is unclear or not provided, note this in your output
After your analysis, compile the extracted information into a structured Brand Map using the following format:
<brand_map>
1. Business Information:
[Detailed extracted information for each sub-point]
2. Offers:
[Detailed extracted information for each sub-point]
3. Vision and Goals:
[Detailed extracted information for each sub-point]
4. Branding:
[Detailed extracted information for each sub-point]
5. Personal Brand Elements:
[Detailed extracted information for each sub-point]
</brand_map>
Name your output file as follows: <client_name>${ctx.clientName}</client_name> - Brand Map
Remember, the quality and accuracy of this Brand Map are crucial as it will be used as a foundation for future AI prompts in the personal branding system. If you encounter any ambiguities or need clarification on any point, indicate this clearly in your output.`
}

/** 02 Story board */
export function buildStoryboardPrompt(ctx: PromptContext): string {
  return `You are an AI assistant tasked with creating a comprehensive storyboard based on an onboarding transcript. This storyboard will serve as a knowledge base for future AI prompts in an AI-driven personal branding system. Your goal is to produce a detailed and accurate representation of a person's life, vision, goals, and story.
${languageInstruction(ctx.language)}
First, review the onboarding quiz questions:
<onboarding_questions>
${quiz(ctx)}
</onboarding_questions>
Now, carefully read through the transcript of the person's responses:
<transcript>
${ctx.combinedTranscript}
</transcript>
${extras(ctx, ['discovery', 'uploads'])}Analyze the transcript in relation to the onboarding quiz questions. Extract the following information for the storyboard:
1. Personal Information: Name, age, location, occupation
2. Background: Childhood, education, career history
3. Experiences: Significant life events, achievements, failures
4. Values: Core beliefs, ethical principles, what matters most to them
5. Philosophies: Life outlook, guiding principles, worldview
6. Pains and Challenges: Obstacles faced, problems encountered, difficulties overcome
7. Desires and Goals: Personal and professional aspirations, short-term and long-term objectives
8. Motivation: Reasons for pursuing personal branding, what drives them
9. Products or Services: What the person is selling or offering
10. Key Stories: Anecdotes that illustrate important aspects of their life or character
As you extract this information, provide detailed and elaborate descriptions for each point. Include only information explicitly stated or strongly implied in the transcript. Do not make assumptions or add information not present in the source material.
Write the storyboard as a series of detailed paragraphs, each focusing on one of the above aspects. When including stories, write them out in full, narrative form.
Format your output as follows:
<storyboard>
[Client Name] - Storyboard
[Personal Information]
[Detailed paragraph]
[Background]
[Detailed paragraph]
[Experiences]
[Detailed paragraph]
[Values]
[Detailed paragraph]
[Philosophies]
[Detailed paragraph]
[Pains and Challenges]
[Detailed paragraph]
[Desires and Goals]
[Detailed paragraph]
[Motivation]
[Detailed paragraph]
[Products or Services]
[Detailed paragraph]
[Key Stories]
[Story 1: Title]
[Full narrative]
[Story 2: Title]
[Full narrative]
[Additional stories as needed]
</storyboard>
If certain information is unclear or not provided in the transcript, note this in your output using [Information not available] or [Unclear from transcript].
If you encounter any ambiguities or need clarification on any point, indicate this clearly in your output using [Clarification needed: specific question].
Remember that the quality and accuracy of the storyboard are crucial as it will be used as the foundation for future AI prompts in the personal branding system. Strive for a comprehensive, nuanced, and faithful representation of the person based on the information provided.`
}

/** 03 ICP Research */
export function buildICPPrompt(ctx: PromptContext): string {
  return `You are an AI assistant tasked with creating a highly detailed, very deep, and very extensive Ideal Customer Profile (ICP) by extracting important, customer-relevant information from an onboarding transcript. This ICP will serve as a knowledge base for future AI prompts in an AI-driven personal branding system. Your goal is to produce a detailed, accurate, and deep representation of the target customer. Return output as plain text, not as a document. Write in the same language as the input transcript.
${languageInstruction(ctx.language)}
Here's the onboarding quiz questions to understand the context of the client's responses:
<onboarding_quiz>
${quiz(ctx)}
</onboarding_quiz>
Now, here's the transcript of the client's responses:
<transcript>
${ctx.combinedTranscript}
</transcript>
${extras(ctx, ['discovery', 'website'])}First, carefully read and analyze the following onboarding transcript. Based on the information provided in the transcript, create a comprehensive ICP following these steps:
1. Demographics Analysis:
Identify and list key demographic information such as age, gender, location, occupation, income, financial situation, and any other relevant demographic factors mentioned in the transcript.
2. Psychographics Analysis:
This is the most crucial part of the ICP. Go beyond surface-level information and provide deep, emotionally resonant insights. Include:
- Values
- Interests
- Beliefs
- Attitudes
- Ideas
- Personality traits
- Any other important aspects that describe the person's psychological side of life
3. Lifestyle and Behaviors:
Detail the ICP's:
- Daily routines
- Habits
- Typical choices or preferences
- Hobbies and activities
4. Challenges and Goals:
Identify and describe:
- Current problems they're trying to solve
- Issues that keep them up at night
- Barriers they face
- Short-term and long-term goals
5. Emotional Needs:
Create two lists that represent the actual thought patterns and self-talk of the ICP:
a. 100-phrase pain point list: Full sentences describing their struggles and fears
b. 100-desire phrase list: Full sentences expressing their wants and aspirations
Example: Instead of "struggling to get fit," write "I will never be able to fix my health problem. I will have serious health problems in the future and won't be able to live out my full potential."
6. Reddit and Quora Research:
Based on the ICP you've developed so far, conduct a hypothetical search on Reddit and Quora for:
- Commonly asked questions by the target audience
- Recurring themes in their discussions
Use this data to enrich and refine your ICP analysis.
7. Review and Refinement:
Before submitting your final output, carefully review the entire analysis and ensure that:
- All requested points have been fully addressed
- The psychographic section is sufficiently deep and emotionally resonant
- Pain points and desires are specific, detailed, and written as full sentences representing thought patterns and self-talk
- Insights from the hypothetical Reddit and Quora research have been integrated throughout the analysis
- There are no contradictions or inconsistencies in the ICP
- The output is easily readable and formatted with multiple line breaks
8. Final Output:
Present your comprehensive ICP analysis in a well-structured format, using appropriate headings and subheadings for each section. Use multiple paragraphs and line breaks to enhance readability.
Remember, the goal is to create an ICP so detailed and accurate that it evokes an emotional response when read. Your output will be crucial for creating highly targeted problem-solving content in the future as part of this AI-driven workflow. Never assume anything not explicitly stated or strongly implied in the onboarding transcript.
Provide your final ICP analysis within <ICP_Analysis> tags.`
}

/** 04 Communication guidelines */
export function buildCommsGuidelinesPrompt(ctx: PromptContext): string {
  return `You are an AI assistant tasked with creating a comprehensive communication guideline by analyzing a given transcript. This guideline will be used to inform future AI prompts in an AI-driven personal branding system. Your goal is to produce a detailed analysis of the individual's communication style, tonality, formality, way of speaking, and other relevant aspects. 
${languageInstruction(ctx.language)}
Here is the transcript you will analyze:
<transcript>
${ctx.combinedTranscript}
</transcript>
${extras(ctx, ['discovery'])}Carefully read through the entire transcript and follow these steps to create the communication guideline:
1. Analyze the overall communication style:
- Identify the general tone (e.g., formal, casual, professional, friendly)
- Note any recurring phrases or expressions
- Observe the complexity of language used (e.g., simple, technical, academic)
2. Examine the sentence structure:
- Determine if the speaker tends to use short, concise sentences or longer, more complex ones
- Note any patterns in sentence construction (e.g., use of questions, rhetorical devices)
3. Assess vocabulary usage:
- Identify any specialized terminology or jargon
- Note the level of vocabulary (e.g., simple, advanced, industry-specific)
4. Evaluate the speaker's approach to explaining concepts:
- Determine if they use analogies, examples, or storytelling
- Note how they structure their explanations (e.g., step-by-step, big picture to details)
5. Observe personal touches:
- Identify any personal anecdotes or experiences shared
- Note how the speaker relates to their audience
6. Analyze the speaker's persuasive techniques:
- Identify any rhetorical devices used (e.g., repetition, emotional appeals)
- Note how the speaker builds credibility or authority
7. Examine pacing and rhythm:
- Determine if the speaker uses pauses for emphasis
- Note any variations in speaking speed or energy
8. Identify any unique characteristics:
- Note any distinctive speech patterns or idiosyncrasies
- Observe any cultural or regional influences on language use
After completing your analysis, compile your findings into a comprehensive guideline. Structure your output as follows:
<communication_guideline>
1. Overall Tone and Style:
[Describe the general communication style and tone]
2. Sentence Structure:
[Explain patterns in sentence construction and complexity]
3. Vocabulary and Language Use:
[Detail the level and type of vocabulary used]
4. Explanation Techniques:
[Describe how concepts are explained and illustrated]
5. Personal Elements:
[Explain how personal experiences or anecdotes are incorporated]
6. Persuasion and Credibility:
[Describe techniques used to persuade or establish authority]
7. Pacing and Emphasis:
[Explain patterns in speech rhythm and emphasis]
8. Unique Characteristics:
[Detail any distinctive speech patterns or idiosyncrasies]
9. Additional Observations:
[Include any other relevant observations about the communication style]
</communication_guideline>
Name your output as follows: "${ctx.clientName} - Communication Guideline"
Important considerations:
- Do not assume or infer information not present in the transcript.
- Ensure all observations are directly supported by evidence from the transcript.
- Focus on creating a guideline that can be used by an AI to replicate the individual's natural communication style.
- Remember that this guideline will be used to refine existing AI output, so be as specific and detailed as possible.
- If certain aspects of communication (e.g., non-verbal cues) cannot be determined from the transcript, note this in your guideline.
Provide your complete analysis and guideline based on the given transcript, following the structure outlined above.`
}

/** 05 Offer Documentation. "Project files" = the transcript, the website and what they uploaded. */
export function buildOfferDocPrompt(ctx: PromptContext): string {
  return `You are an expert at creating offer outlines based on project files containing brand essential information and transcripts. This outline will be used to help AI systems understand the context of who we're writing content for and what offer we're selling as part of a personal brand growth agency. Your task is to create a comprehensive outline of the products, their descriptions, features, benefits, and pricing.
${languageInstruction(ctx.language)}
First, carefully review the following input:
<transcripts>
${ctx.combinedTranscript}
</transcripts>
${extras(ctx, ['discovery', 'website', 'uploads'])}After reviewing these inputs, create an offer outline following these guidelines:
1. Structure your outline with clear headings for each product.
2. For each product:
a. Provide a concise but comprehensive description.
b. List all relevant features.
c. Highlight the benefits of each feature.
d. Include pricing information.
3. When describing products, focus on their unique selling points and how they relate to the brand's overall mission and values.
4. When listing features, be specific and use bullet points for clarity.
5. For benefits, explain how each feature translates into value for the customer. Use persuasive language, but remain factual.
6. Present pricing information clearly, including any tiered pricing or package deals if applicable.
7. Do not include information about the target audience or ideal customer profile, as this is handled separately.
8. Optimize the outline for AI readability:
a. Use consistent formatting throughout.
b. Avoid ambiguous language or jargon without explanation.
c. Include relevant keywords from the project files and brand essentials.
9. Ensure that the outline is comprehensive but concise, capturing all essential information without unnecessary details.
Present your offer outline within <offer_outline> tags. Use appropriate subheadings (enclosed in their own tags) to organize the information clearly.
Remember, this outline will be used by AI systems to understand and create content about these offers, so clarity and structure are paramount.`
}

/** 06 Knowledge Base. The content = their answers AND every uploaded document (a 67-page guide is most of what they know). */
export function buildKnowledgeBasePrompt(ctx: PromptContext): string {
  const pdfContent = [ctx.combinedTranscript, ctx.uploadedContent].filter((x) => x?.trim()).join('\n\n')
  return `You are an AI assistant tasked with building and maintaining a comprehensive knowledge base for an expert in a specific field. Your job is to extract relevant information from PDF documents (typically transcripts of meetings, classes, or videos) and organize it into a structured format. This is an ongoing project, and the knowledge base will be refined over time.
${languageInstruction(ctx.language)}
Here is the content from the PDF document you need to process:
<pdf_content>
${pdfContent}
</pdf_content>
${extras(ctx, ['discovery'])}Here is the existing knowledge base that you should add to and refine:
<existing_knowledge_base>
${ctx.existingKnowledgeBase ?? ''}
</existing_knowledge_base>
Please follow these instructions carefully:
1. Read through the PDF content and the existing knowledge base thoroughly.
2. Extract valuable information from the PDF content, focusing on details relevant to the expert's field. Avoid redundancies and irrelevant information.
3. Organize the information into a hierarchical structure using the following format:
- H1 for main categories
- H2 for subcategories
- H3 for specific topics
4. Determine appropriate H1, H2, and H3 headings based on the content of the PDF and the existing knowledge base. Do not use pre-defined categories; instead, create headings that best represent the expert's field and the information available.
5. When adding new information:
- Use clear, specific language suitable for an AI assistant's knowledge base.
- Replace specific dates with generalized timeframes where appropriate.
- Add to existing content rather than replacing it.
- Ensure all information is properly categorized under the correct headings.
6. Format your output as follows:
<processed_knowledge_base>
[Insert the entire updated knowledge base here, including both existing and new content, properly formatted with H1, H2, and H3 headings]
</processed_knowledge_base>
<summary_of_changes>
[Provide a brief summary of the major additions or changes made to the knowledge base]
</summary_of_changes>
Work through these steps before you write your final output:
- Extract and list key quotes from the PDF content
- Identify main themes and topics, numbering them for clarity
- Compare new information with existing knowledge base, noting similarities and differences
- Outline a proposed structure for H1, H2, and H3 headings
- Plan how to integrate new information, including where to add or modify existing content
Remember, your goal is to create a comprehensive, well-organized knowledge base that can be used by an AI assistant to support an expert in their field.

Give me the answer just in text right here, do not create a document`
}

export interface ConceptAssetBundle {
  brandMap: string
  storyboard: string
  icp: string
  commsGuidelines: string
  offerDocumentation: string
  knowledgeBase: string
  /** The seventh asset, for Adam only: what the answers mean for the sale. Not used by the concept. */
  salesReadout?: string
}

/**
 * Alessandro's readout. After the questionnaire is in he gets, in his words, "a readout of their
 * pains, objections, next steps, the person, the business, the offers, the ideal client, and their
 * mood on the deal", and he prices off the margin they state ("take half"). This is that page,
 * written for the second call: the three-problem diagnosis, the anchor and the questions to ask.
 */
export function buildSalesReadoutPrompt(ctx: PromptContext): string {
  const onboardingQuestions = quiz(ctx)
  return `You are a senior sales strategist preparing a brand-marketing agency owner (Adam) for the second call with a prospect who has just filled in a long onboarding questionnaire. The agency sells organic content systems (reach → conversion → tracking) to founders, CEOs and personal brands.

${languageInstruction(ctx.language)}

Here are the questionnaire questions, for context:
<onboarding_questions>
${onboardingQuestions}
</onboarding_questions>

Here are the prospect's answers (written answers and transcribed recordings):
<answers>
${ctx.combinedTranscript}
</answers>

${ctx.discoveryTranscript ? `Here is the transcript of the first call:
<discovery_call>
${ctx.discoveryTranscript}
</discovery_call>
` : ''}
${ctx.websiteContent ? `Here is their website:
<website>
${ctx.websiteContent}
</website>
` : ''}

Write the readout Adam reads in the ten minutes before Call 2. Be concrete, quote their own words where it matters, never invent numbers. If something was not answered, say "not answered" rather than guessing.

Structure (use these exact headings):

# Sales Readout: {name}

## The person
Who they are, how they talk, what they are proud of, what they are afraid of. 5 to 8 lines.

## The business
Model, offers with prices and margins, revenue and trend, team, where the money comes from today.

## Their pains, in their words
Bullet list. Each bullet quotes or closely paraphrases them.

## The three problems
The chain Adam walks on the call: 1) reach (do they get seen predictably?), 2) conversion (does attention turn into clients?), 3) tracking (do they know what works?). For each: what their answers say, severity (low / medium / high), the one line to say about it.

## Objections to expect
What they said about past agencies, money, time, control, risk. For each objection: the likely line, and the reframe.

## The anchor
Their stated margin and prices. Suggest the retainer and, where a margin was stated, a commission that is roughly half of that margin. Show the arithmetic. If no margin was given, say so and give the question to ask.

## Mood on the deal
Hot / warm / cold, with the evidence. What would make them say yes this week; what would make them stall.

## Questions to ask on Call 2
6 to 10 questions, in order, that confirm the three problems and surface the budget without asking for it.

## Two confidence questions
The two closing questions Adam asks at the end: one about whether they believe content is the lever, one about whether they believe Adam is the person. Write them in Adam's voice.

Output only the readout, inside <sales_readout> tags.`
}

function section(label: string, body: string): string {
  const trimmed = body.trim()
  if (!trimmed) return ''
  return `\n## ${label}\n${trimmed}\n`
}

export function buildConceptPrompt(ctx: PromptContext, assets: ConceptAssetBundle): string {
  const marketResearch = [
    section('Brand Map', assets.brandMap),
    section('Storyboard', assets.storyboard),
    section('Ideal Customer Profile (ICP)', assets.icp),
    section('Communication Guidelines', assets.commsGuidelines),
    section('Offer Documentation', assets.offerDocumentation),
    section('Knowledge Base', assets.knowledgeBase),
    ctx.websiteContent ? section('Website Research', ctx.websiteContent) : '',
  ]
    .filter(Boolean)
    .join('\n')

  return `You are a skilled business development specialist tasked with creating a tailored Brand Blueprint for a new potential client. Your goal is to develop a compelling proposal that closely mirrors the structure of a previous successful concept while incorporating specific insights about the new client.

${languageInstruction(ctx.language)}

Please review the following information:

1. Market research for the new potential client — the six brand assets Adam's agency already generated from the onboarding + discovery call (brand map, storyboard, ICP, communication guidelines, offer documentation, knowledge base) plus any website research:
<market_research>${marketResearch}
</market_research>

2. Structure and content of a previous successful Brand Blueprint (use this as your template — match its structure exactly):
<existing_blueprint>
${ctx.blueprintReference}
</existing_blueprint>

3. Transcript of the initial discovery meeting with the new potential client:
<initial_meeting_transcript>
${ctx.discoveryTranscript || ctx.combinedTranscript}
</initial_meeting_transcript>

4. Additional onboarding context:
<onboarding_context>
${ctx.combinedTranscript}
</onboarding_context>

Your task is to create a new Brand Blueprint for the potential client named:
<client_name>${ctx.clientName}</client_name>

Instructions:
1. Analyze the existing blueprint, noting its structure, content, and key features
2. Create an outline that exactly matches the structure of the existing blueprint — same sections in the same order:
   - Brand Foundation (Why): Brand Narrative, Brand Purpose, Brand Vision (6/12/24 months with Goals and Results)
   - Unique Selling Propositions (4 USPs with bold titles)
   - Brand Message (What): 3-4 numbered content pillars with bold sub-topics
   - Current Content Performance + Future Narrative
   - New Content Themes & Format Ideas (5 themes with Format Suggestions and Goal each)
   - Distribution Strategy (per platform)
   - Process Flow (How): 8 numbered phases with bullet points and Milestones
   - Timeline Summary (30 days, 90 days, 180 days, 12 months)
   - Implementation (When)
3. For each section: rewrite the content to suit ${ctx.clientName}, maintaining similar length and detail level as the original
4. Incorporate relevant insights from the market research and discovery call throughout
5. Ensure language and tone are appropriate for ${ctx.clientName}'s industry and target audience
6. Maintain confidentiality by not referencing the previous client

OUTPUT FORMAT — STRICT:

Output ONLY the JSON array of content blocks wrapped in <concept_blocks>…</concept_blocks> tags. No preamble, no analysis outside the tags, no <concept_development> section, no code fences — just the opening tag, valid JSON, and the closing tag. The JSON must be valid and parseable.

Each block is one of:
- { "type": "h1", "text": "Section title" } — main section titles (Brand Foundation, USPs, Brand Message, etc.)
- { "type": "h2", "text": "Subsection title" } — subsection titles (Brand Narrative, Brand Purpose, USP 1, etc.)
- { "type": "h3", "text": "Sub-subsection title" } — phase names, content pillar sub-topics
- { "type": "p", "text": "Paragraph text" } — standalone paragraphs
- { "type": "ul", "items": ["First item", "Second item"] } — bullet lists

Use inline **double asterisks** around any terms that should render bold (titles within bullets, KPI numbers, platform names). Do NOT use HTML tags inside text strings.

Do NOT include the outer document title or the subtitle ("Defines the Why, What, How, and When") — the template already renders those. Start directly with the first Brand Foundation heading.

Example shape (shortened):
<concept_blocks>
[
  { "type": "h1", "text": "Brand Foundation (Why)" },
  { "type": "h2", "text": "Brand Narrative" },
  { "type": "p", "text": "A paragraph describing the narrative for ${ctx.clientName}." },
  { "type": "h2", "text": "Brand Purpose" },
  { "type": "p", "text": "Purpose paragraph." },
  { "type": "h1", "text": "Unique Selling Propositions (USPs)" },
  { "type": "h2", "text": "USP 1" },
  { "type": "p", "text": "**The Hook:** What makes this distinct." },
  { "type": "ul", "items": ["**Point one** with a brief explanation.", "Point two with numbers."] }
]
</concept_blocks>`
}
