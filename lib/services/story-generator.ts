/**
 * Story generation: Claude writes the story, gpt-image-1 draws the illustration,
 * and the image is uploaded to the `story-illustrations` bucket.
 *
 * Moved out of app/api/generate-story/route.ts unchanged (same models, prompt
 * and image settings) so the route only orchestrates auth → reserve → generate
 * → save → finish. This module also reports cost telemetry for usage_events.meta.
 *
 * Server only.
 */
import Anthropic from '@anthropic-ai/sdk'
import type OpenAI from 'openai'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { PhysicalCharacteristics, StoryProfile, SupportedImageType } from '@/lib/stories/generationRequest'

export const STORY_TEXT_MODEL = 'claude-sonnet-4-6'
export const STORY_IMAGE_MODEL = 'gpt-image-1'
export const STORY_IMAGE_SIZE = '1024x1024'
export const STORY_IMAGE_QUALITY = 'medium'

export interface SourceIllustrationInput {
  title: string
  description: string | null
  /** Null when the image couldn't be loaded: the prompt still mentions it, as before. */
  image: { base64: string; mediaType: SupportedImageType } | null
}

export interface GeneratedStory {
  title: string
  content: string
  illustrations: { description: string; position: number; imageUrl?: string }[]
  warning?: string
}

/** Written into usage_events.meta. Mutated as generation progresses so a failure still reports what was spent. */
export interface StoryTelemetry {
  text_model: string
  input_tokens?: number
  output_tokens?: number
  stop_reason?: string | null
  image_model?: string
  image_size?: string
  image_quality?: string
  images_requested: number
  images_generated: number
  /** OpenAI image `usage` when the API returns it (gpt-image-1 does). */
  image_usage?: unknown[]
  source_illustration: boolean
  source_illustration_image_attached: boolean
}

export function newStoryTelemetry(): StoryTelemetry {
  return {
    text_model: STORY_TEXT_MODEL,
    images_requested: 0,
    images_generated: 0,
    source_illustration: false,
    source_illustration_image_attached: false,
  }
}

export type StoryGenerationResult =
  | { ok: true; story: GeneratedStory }
  | { ok: false; error: string }

export function buildCharacterDescription(childName: string, characteristics: PhysicalCharacteristics | null | undefined): string {
  if (!characteristics) return ''

  const parts: string[] = []

  // Only add characteristics that are specified (not null and not "diverse")
  if (characteristics.skinTone && characteristics.skinTone !== 'diverse') {
    parts.push(`${characteristics.skinTone} skin tone`)
  }
  if (characteristics.hairColor && characteristics.hairColor !== 'diverse') {
    parts.push(`${characteristics.hairColor} hair`)
  }
  if (characteristics.eyeColor && characteristics.eyeColor !== 'diverse') {
    parts.push(`${characteristics.eyeColor} eyes`)
  }
  if (characteristics.gender && characteristics.gender !== 'diverse' && characteristics.gender !== 'prefer-not-to-say') {
    // Map gender to child-appropriate terms
    const genderMap: Record<string, string> = {
      'male': 'boy',
      'female': 'girl',
      'non-binary': 'child',
      'genderfluid': 'child',
      'genderqueer': 'child',
    }
    parts.push(genderMap[characteristics.gender] || 'child')
  }

  if (parts.length === 0) return ''

  return `When depicting the main character ${childName}, show them as a ${parts.join(', ')}. `
}

const wordCountByLevel: Record<string, { min: number; max: number; sentences: string }> = {
  'Pre-K': { min: 25, max: 40, sentences: '3-5 very short sentences' },
  'Kindergarten': { min: 40, max: 60, sentences: '5-8 short sentences' },
  '1st Grade': { min: 60, max: 100, sentences: '8-12 simple sentences' },
  '2nd Grade': { min: 100, max: 150, sentences: '10-15 sentences' },
  '3rd Grade': { min: 150, max: 250, sentences: '15-20 sentences' },
  '4th Grade': { min: 250, max: 350, sentences: '20-25 sentences' },
  '5th Grade': { min: 350, max: 450, sentences: '25-30 sentences' },
  '6th Grade': { min: 450, max: 550, sentences: '30-35 sentences' },
}

export function buildStoryPrompt(
  profile: StoryProfile,
  customPrompt: string | null,
  sourceIllustration: Pick<SourceIllustrationInput, 'title' | 'description'> | null
): string {
  const { childName, age, readingLevel, favoriteThings, parentSummary } = profile
  const levelConfig = wordCountByLevel[readingLevel] || wordCountByLevel['Kindergarten']

  const illustrationContext = sourceIllustration
    ? `\n\nIMPORTANT: The user has provided an illustration image titled "${sourceIllustration.title}"${sourceIllustration.description ? ` with the description: "${sourceIllustration.description}"` : ''}. You must create a story that is INSPIRED BY and INCORPORATES what you see in this image, keeping in mind the title${sourceIllustration.description ? ' and description' : ''} the user provided. The image should be central to the story - use the characters, setting, objects, or scene depicted in the illustration as the foundation for your story. Be creative in weaving the visual elements into an engaging narrative.`
    : ''

  return `You are a creative children's story writer. Generate an engaging, age-appropriate story for a child with the following profile:

- Name: ${childName}
- Age: ${age}
- Reading Level: ${readingLevel}
- Interests: ${favoriteThings.join(', ')}
${parentSummary ? `- About the child: ${parentSummary}` : ''}

${customPrompt ? `The child specifically requested: ${customPrompt}` : ''}${illustrationContext}

CRITICAL LENGTH REQUIREMENTS for ${readingLevel} reading level:
- Story MUST be ${levelConfig.min}-${levelConfig.max} words total (${levelConfig.sentences})
- Use simple, common words appropriate for ${readingLevel} readers
- Keep sentences short and easy to read
- DO NOT exceed ${levelConfig.max} words under any circumstances

Please write a story that:
1. Strictly follows the word count limit above - this is the most important requirement
2. Uses vocabulary and sentence structure appropriate for ${readingLevel}
3. Incorporates the child's interests naturally into the story
4. Is engaging and fun
5. Has a simple beginning, middle, and end
6. Features ${childName} as the main character${sourceIllustration ? '\n7. Is directly inspired by and incorporates elements from the provided illustration' : ''}

Provide exactly 1 illustration description for the most exciting moment in the story. The position should be the character index in the story content where the illustration should appear (typically near the middle or climax).

CRITICAL JSON OUTPUT REQUIREMENTS:
- You MUST respond with ONLY valid JSON, nothing else
- Do NOT include any text before or after the JSON
- Do NOT include markdown code blocks or backticks
- Do NOT include explanations or commentary
- Your entire response must be parseable as JSON

Respond in this exact JSON format:
{
  "title": "Short Title Here",
  "content": "Full story text here...",
  "illustrations": [
    {"description": "A vivid, detailed scene description suitable for illustration generation", "position": 0}
  ]
}`
}

/**
 * Pulls the JSON object out of Claude's reply. 'unparseable' when there is no
 * JSON, 'invalid' when it lacks a title or content.
 */
export function parseStoryResponse(responseText: string): GeneratedStory | 'unparseable' | 'invalid' {
  let storyData: GeneratedStory
  try {
    const jsonMatch = responseText.match(/\{[\s\S]*\}/)
    if (!jsonMatch) return 'unparseable'
    storyData = JSON.parse(jsonMatch[0])
  } catch {
    return 'unparseable'
  }
  if (!storyData || !storyData.title || !storyData.content) return 'invalid'
  if (!Array.isArray(storyData.illustrations)) storyData.illustrations = []
  return storyData
}

interface IllustrationResult {
  imageUrl: string | null
  error?: string
}

async function generateAndUploadIllustration(
  description: string,
  openai: OpenAI,
  storage: SupabaseClient,
  childName: string,
  physicalCharacteristics: PhysicalCharacteristics | null | undefined,
  telemetry: StoryTelemetry
): Promise<IllustrationResult> {
  try {
    // Build character appearance description if physical characteristics are provided
    const characterDescription = buildCharacterDescription(childName, physicalCharacteristics)

    // Generate image with gpt-image-1
    const response = await openai.images.generate({
      model: STORY_IMAGE_MODEL,
      prompt: `Children's book illustration in a colorful, friendly watercolor style. Scene: ${description}. ${characterDescription}IMPORTANT STYLE REQUIREMENTS: Do NOT include any text, words, letters, numbers, or writing of any kind in the image. This must be a purely visual illustration with no textual elements whatsoever. Style should be warm, inviting, whimsical, with soft colors suitable for a children's storybook.`,
      n: 1,
      size: STORY_IMAGE_SIZE,
      quality: STORY_IMAGE_QUALITY,
    })

    if (response.usage) {
      telemetry.image_usage = [...(telemetry.image_usage ?? []), response.usage]
    }

    // gpt-image-1 returns base64-encoded image data (not a URL)
    const b64Image = response.data?.[0]?.b64_json
    if (!b64Image) return { imageUrl: null }
    telemetry.images_generated += 1

    const imageBuffer = Buffer.from(b64Image, 'base64')

    // Generate unique filename
    const timestamp = Date.now()
    const randomId = Math.random().toString(36).substring(2, 15)
    const filename = `illustrations/${timestamp}-${randomId}.png`

    // Upload to Supabase Storage
    const { error: uploadError } = await storage.storage
      .from('story-illustrations')
      .upload(filename, imageBuffer, {
        contentType: 'image/png',
        cacheControl: '31536000', // Cache for 1 year
      })

    if (uploadError) {
      console.error('Error uploading to Supabase:', uploadError)
      return { imageUrl: null }
    }

    // Get public URL
    const { data: publicUrlData } = storage.storage
      .from('story-illustrations')
      .getPublicUrl(filename)

    return { imageUrl: publicUrlData.publicUrl }
  } catch (error: unknown) {
    console.error('Error generating/uploading illustration:', error)

    // Check for content policy violation from OpenAI
    if (error && typeof error === 'object' && 'code' in error && error.code === 'content_policy_violation') {
      return {
        imageUrl: null,
        error: 'content_policy_violation'
      }
    }

    return { imageUrl: null }
  }
}

export interface StoryGenerationDeps {
  anthropic: Anthropic
  /** Null when OPENAI_API_KEY isn't set: the story is saved without an illustration, as before. */
  openai: OpenAI | null
  /** Service-role client used to upload the generated illustration. */
  storage: SupabaseClient | null
}

/**
 * Generates the story text and illustration. Throws on unexpected API errors;
 * `telemetry` keeps whatever was spent either way.
 */
export async function generateStoryContent(
  profile: StoryProfile,
  customPrompt: string | null,
  sourceIllustration: SourceIllustrationInput | null,
  deps: StoryGenerationDeps,
  telemetry: StoryTelemetry
): Promise<StoryGenerationResult> {
  const prompt = buildStoryPrompt(profile, customPrompt, sourceIllustration)
  telemetry.source_illustration = !!sourceIllustration

  // Build the message content - include image if the source illustration loaded
  let messageContent: Anthropic.MessageCreateParams['messages'][0]['content']
  if (sourceIllustration?.image) {
    telemetry.source_illustration_image_attached = true
    messageContent = [
      {
        type: 'image' as const,
        source: {
          type: 'base64' as const,
          media_type: sourceIllustration.image.mediaType,
          data: sourceIllustration.image.base64,
        },
      },
      {
        type: 'text' as const,
        text: prompt,
      },
    ]
  } else {
    messageContent = prompt
  }

  const message = await deps.anthropic.messages.create({
    model: STORY_TEXT_MODEL,
    max_tokens: 2048,
    temperature: 1,
    messages: [
      {
        role: 'user',
        content: messageContent,
      },
    ],
  })

  telemetry.input_tokens = message.usage?.input_tokens
  telemetry.output_tokens = message.usage?.output_tokens
  telemetry.stop_reason = message.stop_reason

  const responseText = message.content[0]?.type === 'text' ? message.content[0].text : ''
  const parsed = parseStoryResponse(responseText)
  if (parsed === 'unparseable') return { ok: false, error: 'Failed to parse story response' }
  if (parsed === 'invalid') return { ok: false, error: 'Invalid story format' }
  const storyData = parsed

  // Generate the illustration with gpt-image-1 and upload it to Supabase
  let illustrationWarning: string | undefined
  const { openai, storage } = deps

  if (openai && storage && storyData.illustrations.length > 0) {
    telemetry.image_model = STORY_IMAGE_MODEL
    telemetry.image_size = STORY_IMAGE_SIZE
    telemetry.image_quality = STORY_IMAGE_QUALITY
    telemetry.images_requested = storyData.illustrations.length

    const illustrationPromises = storyData.illustrations.map(async (illustration) => {
      const result = await generateAndUploadIllustration(
        illustration.description,
        openai,
        storage,
        profile.childName,
        profile.physicalCharacteristics,
        telemetry
      )

      // Track content policy violations to warn the user
      if (result.error === 'content_policy_violation') {
        illustrationWarning = 'illustration_content_policy'
      }

      return { ...illustration, imageUrl: result.imageUrl || undefined }
    })

    storyData.illustrations = await Promise.all(illustrationPromises)
  }

  if (illustrationWarning) {
    storyData.warning = illustrationWarning
  }

  return { ok: true, story: storyData }
}
