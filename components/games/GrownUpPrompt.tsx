'use client'

import { ParentPinModal } from '@/components/parent/ParentPinModal'
import { GrownUpMathGate } from '@/components/games/GrownUpMathGate'
import type { UseGrownUpUnlockReturn } from '@/lib/hooks/useGrownUpUnlock'

/**
 * The parental gate's prompt, while `unlock.isPrompting`: the Parent PIN when
 * the account has one, otherwise the multiplication question. Shared by the
 * grown-up scoring controls (GrownUpCheckBar) and the paywall, which must sit
 * behind a parental gate (App Store Review Guidelines 1.3 / 5.1.4).
 */
export function GrownUpPrompt({ unlock, purpose }: { unlock: UseGrownUpUnlockReturn; purpose?: string }) {
  if (!unlock.isPrompting) return null
  return unlock.challenge === 'pin' ? (
    <ParentPinModal mode="verify" onSuccess={unlock.confirmUnlock} onCancel={unlock.cancelUnlock} />
  ) : (
    <GrownUpMathGate onSuccess={unlock.confirmUnlock} onCancel={unlock.cancelUnlock} purpose={purpose} />
  )
}
