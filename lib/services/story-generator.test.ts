import { describe, expect, it } from 'vitest'
import { buildCharacterDescription, buildStoryPrompt, parseStoryResponse } from './story-generator'
import type { StoryProfile } from '@/lib/stories/generationRequest'

const profile: StoryProfile = {
  childName: 'Ada',
  age: 6,
  readingLevel: '1st Grade',
  favoriteThings: ['cats', 'space'],
  parentSummary: 'Loves rockets',
  physicalCharacteristics: { skinTone: null, hairColor: null, eyeColor: null, gender: null, pronouns: null },
}

describe('buildStoryPrompt', () => {
  it('builds the prompt from the server-loaded profile', () => {
    const prompt = buildStoryPrompt(profile, 'a rocket trip', null)
    expect(prompt).toContain('- Name: Ada')
    expect(prompt).toContain('- Age: 6')
    expect(prompt).toContain('- Interests: cats, space')
    expect(prompt).toContain('- About the child: Loves rockets')
    expect(prompt).toContain('The child specifically requested: a rocket trip')
    expect(prompt).toContain('Story MUST be 60-100 words total (8-12 simple sentences)')
    expect(prompt).not.toContain('provided illustration')
  })

  it('falls back to Kindergarten length for an unknown level', () => {
    expect(buildStoryPrompt({ ...profile, readingLevel: 'Grade 9' }, null, null)).toContain('Story MUST be 40-60 words')
  })

  it('mentions the source illustration title and description', () => {
    const prompt = buildStoryPrompt(profile, null, { title: 'My Dragon', description: 'green and friendly' })
    expect(prompt).toContain('titled "My Dragon" with the description: "green and friendly"')
    expect(prompt).toContain('7. Is directly inspired by and incorporates elements from the provided illustration')
  })
})

describe('buildCharacterDescription', () => {
  it('skips unspecified and "diverse" traits', () => {
    expect(buildCharacterDescription('Ada', null)).toBe('')
    expect(
      buildCharacterDescription('Ada', { skinTone: 'diverse', hairColor: null, eyeColor: null, gender: 'prefer-not-to-say', pronouns: null })
    ).toBe('')
  })

  it('describes the specified traits', () => {
    expect(
      buildCharacterDescription('Ada', { skinTone: 'medium', hairColor: 'red', eyeColor: 'green', gender: 'female', pronouns: null })
    ).toBe('When depicting the main character Ada, show them as a medium skin tone, red hair, green eyes, girl. ')
  })
})

describe('parseStoryResponse', () => {
  it('extracts JSON even with stray text around it', () => {
    const r = parseStoryResponse('Sure!\n{"title":"T","content":"C","illustrations":[{"description":"d","position":3}]}\nThanks')
    expect(r).toEqual({ title: 'T', content: 'C', illustrations: [{ description: 'd', position: 3 }] })
  })

  it('normalizes missing illustrations to an empty list', () => {
    expect(parseStoryResponse('{"title":"T","content":"C"}')).toEqual({ title: 'T', content: 'C', illustrations: [] })
  })

  it('flags unparseable and invalid replies', () => {
    expect(parseStoryResponse('no json here')).toBe('unparseable')
    expect(parseStoryResponse('{"title": oops}')).toBe('unparseable')
    expect(parseStoryResponse('{"title":"T"}')).toBe('invalid')
  })
})
