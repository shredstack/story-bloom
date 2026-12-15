import { CONTACT_EMAIL, isPlaceholder } from '@/lib/legal'

/** The contact address as a mailto link, or plain text while it's still a placeholder. */
export function ContactEmail() {
  if (isPlaceholder(CONTACT_EMAIL)) return <span>{CONTACT_EMAIL}</span>
  return <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
}
