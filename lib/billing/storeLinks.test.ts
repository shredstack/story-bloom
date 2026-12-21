import { describe, expect, it } from 'vitest'
import { STORE_CATALOG } from './store-catalog'
import { PLAY_STORE_LISTED, PLAY_STORE_URL } from './storeLinks'

describe('store links', () => {
  it('links to Google Play only once the app is listed there', () => {
    expect(PLAY_STORE_URL === null).toBe(!PLAY_STORE_LISTED)
    if (PLAY_STORE_URL) expect(PLAY_STORE_URL).toContain(`id=${STORE_CATALOG.appBundleId}`)
  })

  it('never lists Google Play while the catalog has it off (the iOS-first launch)', () => {
    if (PLAY_STORE_LISTED) expect(STORE_CATALOG.googlePlay).toBe(true)
  })
})
