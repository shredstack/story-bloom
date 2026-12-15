import { NextRequest, NextResponse } from 'next/server'
import Replicate from 'replicate'
import { createClient } from '@/lib/supabase/server'
import { requireAccess } from '@/lib/billing/access'
import { getEnforcementMode } from '@/lib/billing/plans'
import { finishUsage, reserveUsage } from '@/lib/billing/usage'

const replicate = new Replicate({
  auth: process.env.REPLICATE_API_TOKEN,
})

export async function POST(request: NextRequest) {
  const startedAt = Date.now()

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  // Paywalled when the account is locked; otherwise not capped (the ledger row
  // below is telemetry only).
  const blocked = await requireAccess(user.id, 'ocr')
  if (blocked) return blocked

  let usageId: string | null = null
  let imageBytes: number | null = null

  try {
    const formData = await request.formData()
    const imageFile = formData.get('image') as File | null

    if (!imageFile) {
      return NextResponse.json({ error: 'No image provided' }, { status: 400 })
    }

    if (!process.env.REPLICATE_API_TOKEN) {
      return NextResponse.json(
        { error: 'Replicate API token not configured' },
        { status: 500 }
      )
    }

    if (!process.env.REPLICATE_OCR_MODEL) {
      return NextResponse.json(
        { error: 'Replicate OCR model not configured' },
        { status: 500 }
      )
    }

    const reservation = await reserveUsage({
      userId: user.id,
      feature: 'ocr',
      requestId: crypto.randomUUID(),
      childId: null,
      mode: getEnforcementMode(),
    })
    usageId = reservation?.id ?? null

    // Convert file to base64 data URI
    const bytes = await imageFile.arrayBuffer()
    imageBytes = bytes.byteLength
    const base64 = Buffer.from(bytes).toString('base64')
    const mimeType = imageFile.type || 'image/png'
    const dataUri = `data:${mimeType};base64,${base64}`

    const output = (await replicate.run(
      process.env.REPLICATE_OCR_MODEL as `${string}/${string}:${string}`,
      {
        input: {
          image: dataUri,
          task: 'ocr',
          max_tokens: 1024,
        },
      }
    )) as { text: string; confidence: string }

    await finishUsage(usageId, 'succeeded', null, {
      model: process.env.REPLICATE_OCR_MODEL,
      image_bytes: imageBytes,
      duration_ms: Date.now() - startedAt,
    })

    return NextResponse.json({
      text: output.text,
      confidence: output.confidence,
    })
  } catch (error) {
    console.error('OCR API error:', error)
    await finishUsage(usageId, 'failed', null, {
      model: process.env.REPLICATE_OCR_MODEL,
      image_bytes: imageBytes,
      duration_ms: Date.now() - startedAt,
      error: error instanceof Error ? error.message.slice(0, 500) : 'unknown',
    })
    return NextResponse.json(
      { error: 'Failed to process image' },
      { status: 500 }
    )
  }
}
